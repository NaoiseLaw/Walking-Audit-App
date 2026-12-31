import { NextRequest, NextResponse } from 'next/server'
import { authService } from '@/lib/services/auth.service'
import { ApiError } from '@/lib/api-error'
import { badRequest } from '@/lib/auth-helpers'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    // role is never read from the request: every sign-up is an auditor.
    // Admin roles are granted by an admin, not chosen at sign-up.
    const { email, password, name, organization, county } = body

    if (!email || !password || !name) {
      return badRequest('email, password, and name are required')
    }

    const user = await authService.register({ email, password, name, organization, county })
    return NextResponse.json(user, { status: 201 })
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode })
    }
    console.error('[register] Unexpected error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
