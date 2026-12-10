import { describe, it, expect } from 'vitest'
import { applyBrandColor, brandColorVariables } from '../../utils/brand-color'

describe('brand-color', () => {
  describe('brandColorVariables', () => {
    it('should give the color with a darker hover and a light tint', () => {
      expect(brandColorVariables('#0f766e')).toEqual({
        '--chat-primary': '#0f766e',
        '--chat-bg-message-user': '#0f766e',
        '--chat-primary-hover': '#0c5e58',
        '--chat-primary-light': '#e7f1f1'
      })
    })

    it('should use a color that is not #rrggbb as is, without shades', () => {
      expect(brandColorVariables('red')).toEqual({
        '--chat-primary': 'red',
        '--chat-bg-message-user': 'red'
      })
    })
  })

  describe('applyBrandColor', () => {
    it('should set the variables on the element', () => {
      const element = document.createElement('div')

      applyBrandColor(element, '#9d174d')

      expect(element.style.getPropertyValue('--chat-primary')).toBe('#9d174d')
    })

    it('should leave the element alone without a color', () => {
      const element = document.createElement('div')

      applyBrandColor(element, undefined)

      expect(element.getAttribute('style')).toBeNull()
    })
  })
})
