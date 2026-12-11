import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, fakeServer, ok } from '../test/render-app'
import { ApiError } from './client'
import { createProject, deleteProject, getProject, listProjects } from './projects'

const PROJECT = { id: 7, name: 'Сайт', domain: null, connection: null, openTickets: 0, deletable: true }

describe('projects', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should read the project list', async () => {
    const list = { projects: [PROJECT], limit: { used: 1, max: 5 } }
    fakeServer({ 'GET /api/admin/projects': ok(list) })

    await expect(listProjects()).resolves.toEqual(list)
  })

  it('should read one project and turn a foreign one into PROJECT_NOT_FOUND', async () => {
    fakeServer({
      'GET /api/admin/projects/7': ok(PROJECT),
      'GET /api/admin/projects/8': fail(404, 'PROJECT_NOT_FOUND'),
    })

    await expect(getProject(7)).resolves.toEqual(PROJECT)
    await expect(getProject('8')).rejects.toMatchObject({ status: 404, code: 'PROJECT_NOT_FOUND' })
  })

  it('should keep a project number taken from the address inside one path segment', async () => {
    const fetchMock = fakeServer({ 'GET /api/admin/projects/8%2F..%2F..': fail(404, 'PROJECT_NOT_FOUND') })

    await expect(getProject('8/../..')).rejects.toMatchObject({ status: 404 })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/admin/projects/8%2F..%2F..')
  })

  it('should send the name and domains to create a project and pass the limit error on', async () => {
    const fetchMock = fakeServer({
      'POST /api/admin/projects': [{ status: 201, body: { success: true, data: PROJECT } }, fail(409, 'PROJECT_LIMIT_REACHED')],
    })

    await expect(createProject({ name: 'Сайт', domains: ['мебель-дом.рф'] })).resolves.toEqual(PROJECT)
    const error: unknown = await createProject({ name: 'Ещё', domains: ['site.example'] }).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 409, code: 'PROJECT_LIMIT_REACHED' })
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ name: 'Сайт', domains: ['мебель-дом.рф'] }))
  })

  it('should send the confirm name to delete a project and pass refusals on', async () => {
    const fetchMock = fakeServer({
      'DELETE /api/admin/projects/7': [ok({ id: 7 }), fail(400, 'CONFIRM_NAME_MISMATCH')],
    })

    await expect(deleteProject(7, 'Сайт')).resolves.toBeUndefined()
    await expect(deleteProject(7, 'Не тот')).rejects.toMatchObject({ status: 400, code: 'CONFIRM_NAME_MISMATCH' })
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ confirmName: 'Сайт' }))
  })
})
