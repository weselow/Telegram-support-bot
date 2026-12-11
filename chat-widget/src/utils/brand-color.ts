/**
 * Brand color of the widget: CSS variables set on the widget's own elements,
 * so they win over the defaults of base.css and never leak to the host page.
 */

const HEX_COLOR = /^#[0-9a-f]{6}$/i

/** Mix a #rrggbb color with black (amount < 0) or white (amount > 0), amount in -1..1 */
function mix(color: string, amount: number): string {
  const target = amount < 0 ? 0 : 255
  const share = Math.abs(amount)
  const channels = [1, 3, 5].map((start) => {
    const value = parseInt(color.slice(start, start + 2), 16)
    return Math.round(value + (target - value) * share)
  })
  return '#' + channels.map((value) => value.toString(16).padStart(2, '0')).join('')
}

/** CSS variables for a brand color; a color that is not #rrggbb is used as is, without shades */
export function brandColorVariables(color: string): Record<string, string> {
  const variables: Record<string, string> = {
    '--chat-primary': color,
    '--chat-bg-message-user': color
  }
  if (HEX_COLOR.test(color)) {
    variables['--chat-primary-hover'] = mix(color, -0.2)
    variables['--chat-primary-light'] = mix(color, 0.9)
  }
  return variables
}

/** Set the brand color on an element; no color — the element keeps the stylesheet colors */
export function applyBrandColor(element: HTMLElement, color: string | undefined): void {
  if (!color) return
  for (const [name, value] of Object.entries(brandColorVariables(color))) {
    element.style.setProperty(name, value)
  }
}
