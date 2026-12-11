/**
 * Widget look set in the project settings on the server (GET /api/chat/widget-settings).
 *
 * Precedence: whatever the page sets explicitly (data attributes, script url
 * parameters, window.DellShopChatConfig) wins over the server; everything the
 * page leaves out comes from the server. So the owner changes the look in the
 * admin panel without touching the embed code, and an embed code that pins a
 * setting keeps it.
 */

import type { PartialWidgetConfig } from '../types/config'

export interface ServerWidgetSettings {
  /** Operator name in the chat header: the bot name or the project's own one */
  operatorName: string
  /** Operator picture (relative to the server); null — the first letter of the name */
  avatarUrl: string | null
  /** Header and button color, #rrggbb */
  color: string
  position: 'right' | 'left'
  variant: 'auto' | 'modal' | 'drawer'
  sound: boolean
  notifications: boolean
  autoOpen: boolean
}

/**
 * The standard color of the stylesheet (--chat-primary in styles/base.css). The
 * server gives it while the owner has not picked a color; the widget then sets
 * no color of its own, so the stylesheet shades and a site's CSS stay in force.
 */
const STANDARD_COLOR = '#0066cc'

const POSITIONS = ['right', 'left']
const VARIANTS = ['auto', 'modal', 'drawer']

/** The server answer has every field of the expected kind */
export function isServerWidgetSettings(value: unknown): value is ServerWidgetSettings {
  if (typeof value !== 'object' || value === null) return false
  const s = value as Record<string, unknown>
  return (
    typeof s.operatorName === 'string' &&
    (s.avatarUrl === null || typeof s.avatarUrl === 'string') &&
    typeof s.color === 'string' &&
    POSITIONS.includes(s.position as string) &&
    VARIANTS.includes(s.variant as string) &&
    typeof s.sound === 'boolean' &&
    typeof s.notifications === 'boolean' &&
    typeof s.autoOpen === 'boolean'
  )
}

/** Drop keys the page left undefined, so they do not wipe the server value */
function definedOnly(config: PartialWidgetConfig): PartialWidgetConfig {
  return Object.fromEntries(
    Object.entries(config).filter(([, value]) => value !== undefined)
  ) as PartialWidgetConfig
}

/**
 * Page config on top of the server settings. The server color is skipped when
 * the page picked the chatgpt theme (it has its own colors) and when it is the
 * standard color (the stylesheet already has it).
 */
export function mergeServerSettings(
  page: PartialWidgetConfig,
  server: ServerWidgetSettings
): PartialWidgetConfig {
  const pageConfig = definedOnly(page)
  const keepStylesheetColor =
    pageConfig.themePreset === 'chatgpt' || server.color.toLowerCase() === STANDARD_COLOR
  const serverColor = keepStylesheetColor ? {} : { brandColor: server.color }
  return {
    variant: server.variant,
    position: server.position,
    sound: server.sound,
    notifications: server.notifications,
    autoOpen: server.autoOpen,
    ...pageConfig,
    theme: { ...serverColor, ...pageConfig.theme }
  }
}
