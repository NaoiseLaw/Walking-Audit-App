/**
 * @jest-environment node
 *
 * Google sign-in links to an existing account by email. Google says to
 * trust `email` only when `email_verified` is true, otherwise a Google
 * account holding someone else's unverified address could take over their
 * Walking Audit account, admin role included.
 */

const mockPayload: { current: Record<string, unknown> | null } = { current: null }

jest.mock('google-auth-library', () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({
    verifyIdToken: async () => ({ getPayload: () => mockPayload.current }),
  })),
}))

jest.mock('@/lib/supabase-admin', () => ({
  supabase: {},
  toCamel: (x: unknown) => x,
}))

import { NextRequest } from 'next/server'
import { authService } from '@/lib/services/auth.service'
import { POST as googlePOST } from '@/app/api/v1/auth/google/route'
import { POST as loginPOST } from '@/app/api/v1/auth/login/route'

const post = (handler: (req: NextRequest) => Promise<Response>, url: string, body: unknown) =>
  handler(
    new NextRequest(url, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    })
  )

describe('Google sign-in', () => {
  const OLD_ENV = process.env.GOOGLE_CLIENT_ID

  beforeAll(() => {
    process.env.GOOGLE_CLIENT_ID = 'test-client-id'
  })
  afterAll(() => {
    process.env.GOOGLE_CLIENT_ID = OLD_ENV
  })
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('refuses a token whose email is not verified', async () => {
    mockPayload.current = { sub: 'g1', email: 'admin@example.test', email_verified: false }
    const spy = jest.spyOn(authService, 'loginWithGoogle')

    const res = await post(googlePOST, 'http://localhost/api/v1/auth/google', { credential: 'x' })

    expect(res.status).toBe(401)
    expect(spy).not.toHaveBeenCalled()
  })

  it('refuses a token with no email_verified claim', async () => {
    mockPayload.current = { sub: 'g2', email: 'admin@example.test' }
    const spy = jest.spyOn(authService, 'loginWithGoogle')

    const res = await post(googlePOST, 'http://localhost/api/v1/auth/google', { credential: 'x' })

    expect(res.status).toBe(401)
    expect(spy).not.toHaveBeenCalled()
  })

  it('accepts a verified email', async () => {
    mockPayload.current = { sub: 'g3', email: 'ok@example.test', email_verified: true, name: 'Ok' }
    const spy = jest
      .spyOn(authService, 'loginWithGoogle')
      .mockResolvedValueOnce({
        user: { id: 'u', email: 'ok@example.test', name: 'Ok', role: 'auditor', emailVerified: true, avatarUrl: null },
        tokens: { accessToken: 'a', refreshToken: 'r' },
      })

    const res = await post(googlePOST, 'http://localhost/api/v1/auth/google', { credential: 'x' })

    expect(res.status).toBe(200)
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ email: 'ok@example.test' }))
  })
})

describe('Google sign-in errors', () => {
  it('does not echo internal error details', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-client-id'
    mockPayload.current = { sub: 'g4', email: 'e@example.test', email_verified: true }
    jest
      .spyOn(authService, 'loginWithGoogle')
      .mockRejectedValueOnce(new Error('database secret detail'))
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)

    const res = await post(googlePOST, 'http://localhost/api/v1/auth/google', { credential: 'x' })

    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain('secret detail')
    errSpy.mockRestore()
    jest.restoreAllMocks()
  })
})

describe('login error responses', () => {
  it('does not echo internal error details', async () => {
    jest
      .spyOn(authService, 'login')
      .mockRejectedValueOnce(new Error('connection string secret detail'))
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)

    const res = await post(loginPOST, 'http://localhost/api/v1/auth/login', {
      email: 'x@example.test',
      password: 'not-a-real-password-1',
    })

    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain('secret detail')
    errSpy.mockRestore()
  })
})
