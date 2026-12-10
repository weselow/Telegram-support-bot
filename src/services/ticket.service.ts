import type { User } from '../generated/prisma/client.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { eventRepository } from '../db/repositories/event.repository.js';
import { logger } from '../utils/logger.js';

export interface CreateTicketData {
  projectId: number;
  tgUserId: bigint;
  tgUsername: string | null;
  tgFirstName: string;
  topicId: number;
  sourceUrl?: string | undefined;
  sourceCity?: string | undefined;
  question?: string | undefined;
}

export async function findUserByTgId(projectId: number, tgUserId: bigint): Promise<User | null> {
  return userRepository.findByTgUserId(projectId, tgUserId);
}

export async function createTicket(data: CreateTicketData): Promise<User> {
  logger.info(
    { projectId: data.projectId, tgUserId: data.tgUserId.toString() },
    'Creating new ticket'
  );

  const user = await userRepository.create({
    projectId: data.projectId,
    tgUserId: data.tgUserId,
    tgUsername: data.tgUsername,
    tgFirstName: data.tgFirstName,
    topicId: data.topicId,
    sourceUrl: data.sourceUrl,
    sourceCity: data.sourceCity,
  });

  await eventRepository.create({
    userId: user.id,
    eventType: 'OPENED',
    question: data.question,
    sourceUrl: data.sourceUrl,
  });

  logger.info(
    { tgUserId: data.tgUserId.toString(), ticketId: user.id },
    'Ticket created'
  );

  return user;
}

export async function findUserByTopicId(projectId: number, topicId: number): Promise<User | null> {
  return userRepository.findByTopicId(projectId, topicId);
}
