import { isInternalNote } from './support.js';
import { supportDeskOf, type BotContext } from '../context.js';
import { findUserByTgId, findUserByTopicId } from '../../services/ticket.service.js';
import { editMirroredUserMessage } from '../../services/message.service.js';
import { editSupportReply, supportReplyFromTopic } from '../../services/reply.service.js';
import { messageRepository } from '../../db/repositories/message.repository.js';
import { captureError } from '../../config/sentry.js';
import { logger } from '../../utils/logger.js';

export async function privateEditHandler(ctx: BotContext): Promise<void> {
  if (!ctx.from || !ctx.editedMessage) {
    return;
  }

  const tgUserId = BigInt(ctx.from.id);
  const user = await findUserByTgId(ctx.project.projectId, tgUserId);

  if (!user) {
    // User not registered yet, nothing to mirror
    return;
  }

  const desk = supportDeskOf(ctx);
  if (desk === null) {
    logger.debug(
      { projectId: ctx.project.projectId, userId: user.id },
      'Project has no support group, edit not mirrored'
    );
    return;
  }

  try {
    await editMirroredUserMessage(desk, ctx.editedMessage, user.id);
  } catch (error) {
    logger.error({ error, tgUserId: ctx.from.id }, 'Failed to mirror edited message');
  }
}

/** Правка заметки для своих: меняется текст записи, посетителю ничего не уходит */
async function updateNoteText(userId: string, topicMessageId: number, text: string): Promise<void> {
  try {
    const note = await messageRepository.findInternalNoteByTopicMessageId(userId, topicMessageId);
    if (note) {
      await messageRepository.updateInternalNoteText(note.id, text);
    }
  } catch (error) {
    logger.error({ error, userId, topicMessageId }, 'Failed to update internal note');
    captureError(error, { userId, topicMessageId, action: 'updateInternalNote' });
  }
}

export async function supportEditHandler(ctx: BotContext): Promise<void> {
  if (!ctx.from || !ctx.editedMessage) {
    return;
  }

  // Ignore bot's own messages
  if (ctx.from.is_bot) {
    return;
  }

  // Get topic ID from message
  const topicId = ctx.editedMessage.message_thread_id;
  if (!topicId) {
    return;
  }

  // Find user by topic ID
  const user = await findUserByTopicId(ctx.project.projectId, topicId);
  if (!user) {
    return;
  }

  const topicMessageId = ctx.editedMessage.message_id;
  const text = ctx.editedMessage.text ?? ctx.editedMessage.caption ?? '';
  if (isInternalNote(text)) {
    await updateNoteText(user.id, topicMessageId, text);
    return;
  }

  try {
    const record = await messageRepository.findByTopicMessageId(user.id, topicMessageId);
    if (!record) {
      logger.debug(
        { topicMessageId, userId: user.id },
        'No record found for edited support message'
      );
      return;
    }

    await editSupportReply(user, supportReplyFromTopic(ctx.editedMessage), record);
  } catch (error) {
    logger.error({ error, topicId, userId: user.id }, 'Failed to edit support reply');
    captureError(error, { topicId, userId: user.id, action: 'editSupportReply' });
  }
}
