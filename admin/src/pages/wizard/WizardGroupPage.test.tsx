import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Wizard } from '../../api/wizard'
import { fakeServer, meOf, ok, renderApp } from '../../test/render-app'

const PROJECT = '/api/admin/projects/7/wizard'
const GROUP = `${PROJECT}/group`
const wizard: Wizard = {
  projectId: 7, name: 'Мебель Дом', domains: ['mebel-dom.example'],
  steps: { site: true, bot: true, group: false, snippet: false, 'first-message': false },
  current: 'group', bot: { username: 'mebel_dom_support_bot', name: 'Бот' },
}

function openGroup(error: string | null, status: 'waiting' | 'failed' | 'connected' = 'failed') {
  fakeServer({
    'GET /api/admin/me': ok(meOf('owner')),
    [`GET ${PROJECT}`]: ok(wizard),
    [`GET ${GROUP}`]: ok({ status, code: 'ABCDEFGH', expiresAt: new Date(Date.now() + 900_000).toISOString(), error, groupTitle: 'Поддержка' }),
  })
  renderApp('/projects/7/setup/group')
}

describe('WizardGroupPage', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['BASIC_GROUP', 'Это обычная группа, а боту нужна группа с темами'],
    ['TOPICS_DISABLED', 'В группе выключены темы'],
    ['BOT_NOT_ADMIN', 'Бот в группе, но он не администратор'],
    ['TOPICS_RIGHT_MISSING', 'Боту не дали право «Управление темами»'],
    ['OTHER_PERSON', 'Код отправил другой человек'],
    ['GROUP_MIGRATED', 'Группа стала супергруппой — отправьте команду с кодом ещё раз'],
    ['GROUP_TAKEN', 'Эта группа уже привязана к другому проекту'],
  ])('should show %s with its own heading %s', async (error, heading) => {
    openGroup(error)
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('heading', { name: heading })).toBeInTheDocument()
    expect(within(alert).getByRole('button', { name: 'Проверить снова' })).toBeInTheDocument()
  })

  it('should show the command and wait for the group', async () => {
    openGroup(null, 'waiting')
    expect(await screen.findByText('/connect ABCDEFGH')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Ждём команду с кодом' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Дальше' })).toBeDisabled()
  })

  it('should allow moving on after the group was connected', async () => {
    openGroup(null, 'connected')
    expect(await screen.findByRole('heading', { name: 'Группа «Поддержка» привязана' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Дальше: код на сайт →' })).toHaveAttribute('href', '/projects/7/setup/snippet')
  })

  it('should check the saved group again without a new command', async () => {
    fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      [`GET ${PROJECT}`]: ok(wizard),
      [`GET ${GROUP}`]: ok({ status: 'failed', code: 'ABCDEFGH', expiresAt: new Date(Date.now() + 900_000).toISOString(), error: 'TOPICS_DISABLED', groupTitle: null }),
      [`POST ${GROUP}/check`]: ok({ status: 'connected', code: null, expiresAt: null, error: null, groupTitle: 'Поддержка' }),
    })
    renderApp('/projects/7/setup/group')
    fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Проверить снова' }))
    expect(await screen.findByRole('heading', { name: 'Группа «Поддержка» привязана' })).toBeInTheDocument()
  })

  it('should replace an expired code on request', async () => {
    fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      [`GET ${PROJECT}`]: ok(wizard),
      [`GET ${GROUP}`]: ok({ status: 'waiting', code: 'ABCDEFGH', expiresAt: new Date(Date.now() - 60_000).toISOString(), error: null, groupTitle: null }),
      [`POST ${GROUP}/code`]: ok({ status: 'waiting', code: 'HGFEDCBA', expiresAt: new Date(Date.now() + 900_000).toISOString(), error: null, groupTitle: null }),
    })
    renderApp('/projects/7/setup/group')
    fireEvent.click(await screen.findByRole('button', { name: 'Получить новый код' }))
    expect(await screen.findByText('/connect HGFEDCBA')).toBeInTheDocument()
  })
})
