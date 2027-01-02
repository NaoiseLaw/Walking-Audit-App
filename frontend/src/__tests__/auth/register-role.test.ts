/**
 * @jest-environment node
 *
 * Sign-up must never let the caller pick a role. Before this fix, POST
 * /api/v1/auth/register passed `role` from the request body straight into
 * the users insert, so anyone could register as system_admin or la_admin
 * and pass every admin check in the services.
 */

const mockInserted: Array<Record<string, unknown>> = []

jest.mock('@/lib/supabase-admin', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: null }) }),
      }),
      insert: (row: Record<string, unknown>) => {
        mockInserted.push(row)
        return {
          select: () => ({
            single: async () => ({
              data: {
                id: 'u1',
                email: row.email,
                name: row.name,
                role: row.role,
                email_verified: true,
                created_at: '2026-12-31T00:00:00Z',
              },
              error: null,
            }),
          }),
        }
      },
    }),
  },
  toCamel: (x: unknown) => x,
}))

import { NextRequest } from 'next/server'
import { authService } from '@/lib/services/auth.service'
import { POST } from '@/app/api/v1/auth/register/route'

const signUp = (body: Record<string, unknown>) =>
  POST(
    new NextRequest('http://localhost/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    })
  )

describe('sign-up role', () => {
  beforeEach(() => {
    mockInserted.length = 0
  })

  it.each(['system_admin', 'la_admin', 'auditor'])(
    'ignores role "%s" in the request body and stores auditor',
    async (role) => {
      const res = await signUp({
        email: `${role}@example.test`,
        password: 'not-a-real-password-1',
        name: 'Test User',
        role,
      })

      expect(res.status).toBe(201)
      expect(mockInserted).toHaveLength(1)
      expect(mockInserted[0].role).toBe('auditor')
      const json = await res.json()
      expect(json.role).toBe('auditor')
    }
  )

  it('service stores auditor even if a caller passes a role', async () => {
    await authService.register({
      email: 'direct@example.test',
      password: 'not-a-real-password-1',
      name: 'Direct Caller',
      // A caller that bypasses the route types must still not set the role.
      ...({ role: 'system_admin' } as Record<string, unknown>),
    } as Parameters<typeof authService.register>[0])

    expect(mockInserted[0].role).toBe('auditor')
  })
})

describe('auth error responses', () => {
  it('register does not echo internal error details', async () => {
    const spy = jest
      .spyOn(authService, 'register')
      .mockRejectedValueOnce(new Error('relation "users" secret detail'))
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)

    const res = await signUp({
      email: 'x@example.test',
      password: 'not-a-real-password-1',
      name: 'X',
    })

    expect(res.status).toBe(500)
    const json = await res.json()
    expect(JSON.stringify(json)).not.toContain('secret detail')
    spy.mockRestore()
    errSpy.mockRestore()
  })
})
