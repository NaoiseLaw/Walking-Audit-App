/**
 * @jest-environment node
 *
 * Pre-registration takeover: someone signs up with another person's email
 * and a password they know. When the real owner later signs in with Google,
 * the account is linked by email, and the squatter's password must stop
 * working. Ownership of a password account is proven only when email
 * verification is on and the address was verified.
 */

const mockUpdates: Array<Record<string, unknown>> = []
const mockExisting: { current: Record<string, unknown> | null } = { current: null }
const mockUpdateError: { current: { message: string } | null } = { current: null }

jest.mock('@/lib/supabase-admin', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        or: () => ({
          is: () => ({ maybeSingle: async () => ({ data: mockExisting.current }) }),
        }),
        eq: () => ({ maybeSingle: async () => ({ data: mockExisting.current, error: null }) }),
      }),
      update: (row: Record<string, unknown>) => {
        mockUpdates.push(row)
        return { eq: async () => ({ error: mockUpdateError.current }) }
      },
    }),
  },
  toCamel: (x: unknown) => x,
}))

type Service = typeof import('@/lib/services/auth.service')

const loadService = (): Service['authService'] => {
  process.env.JWT_SECRET = 'test-access-secret'
  process.env.JWT_REFRESH_SECRET = 'test-refresh-secret'
  let svc: Service['authService'] | undefined
  jest.isolateModules(() => {
    // A fresh module per test so the JWT secrets set above are read at load.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    svc = (require('@/lib/services/auth.service') as Service).authService
  })
  return svc as Service['authService']
}

const passwordAccount = (emailVerified: boolean) => ({
  id: 'victim',
  email: 'victim@example.test',
  name: 'Victim',
  role: 'auditor',
  google_id: null,
  avatar_url: null,
  password_hash: 'squatter-hash',
  email_verified: emailVerified,
})

const googleLogin = (svc: Service['authService']) =>
  svc.loginWithGoogle({ googleId: 'g-victim', email: 'victim@example.test', name: 'Victim' })

describe('Google sign-in linking a password account', () => {
  const OLD = process.env.ENABLE_EMAIL_VERIFICATION

  beforeEach(() => {
    mockUpdates.length = 0
    mockUpdateError.current = null
  })
  afterAll(() => {
    process.env.ENABLE_EMAIL_VERIFICATION = OLD
  })

  it('refuses to sign in when the link update fails, so the old password cannot stay live', async () => {
    process.env.ENABLE_EMAIL_VERIFICATION = 'false'
    mockExisting.current = passwordAccount(true)
    mockUpdateError.current = { message: 'write failed' }

    await expect(googleLogin(loadService())).rejects.toMatchObject({ statusCode: 500 })
  })

  it('still signs in an already-linked account when only the last-login write fails', async () => {
    process.env.ENABLE_EMAIL_VERIFICATION = 'false'
    mockExisting.current = { ...passwordAccount(true), google_id: 'g-victim' }
    mockUpdateError.current = { message: 'write failed' }

    const result = await googleLogin(loadService())

    expect(result.tokens.accessToken).toEqual(expect.any(String))
  })

  it('clears the password when email verification is off', async () => {
    process.env.ENABLE_EMAIL_VERIFICATION = 'false'
    mockExisting.current = passwordAccount(true)

    await googleLogin(loadService())

    expect(mockUpdates[0]).toMatchObject({ google_id: 'g-victim', password_hash: null })
  })

  it('clears the password when the address was never verified', async () => {
    process.env.ENABLE_EMAIL_VERIFICATION = 'true'
    mockExisting.current = passwordAccount(false)

    await googleLogin(loadService())

    expect(mockUpdates[0]).toMatchObject({ google_id: 'g-victim', password_hash: null })
  })

  it('keeps the password when verification is on and the address was verified', async () => {
    process.env.ENABLE_EMAIL_VERIFICATION = 'true'
    mockExisting.current = passwordAccount(true)

    await googleLogin(loadService())

    expect(mockUpdates[0]).toMatchObject({ google_id: 'g-victim' })
    expect(mockUpdates[0]).not.toHaveProperty('password_hash')
  })

  it('leaves an already-linked account alone', async () => {
    process.env.ENABLE_EMAIL_VERIFICATION = 'false'
    mockExisting.current = { ...passwordAccount(true), google_id: 'g-victim' }

    await googleLogin(loadService())

    expect(mockUpdates[0]).not.toHaveProperty('password_hash')
  })
})

describe('password login on an account with no password', () => {
  it('refuses with 401, not a crash', async () => {
    mockExisting.current = { ...passwordAccount(true), password_hash: null, google_id: 'g-victim' }
    const svc = loadService()

    await expect(
      svc.login({ email: 'victim@example.test', password: 'squatter-password' })
    ).rejects.toMatchObject({ statusCode: 401 })
  })
})
