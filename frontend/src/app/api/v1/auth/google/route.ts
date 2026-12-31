import { NextRequest, NextResponse } from 'next/server'
import { OAuth2Client } from 'google-auth-library'
import { authService } from '@/lib/services/auth.service'
import { ApiError } from '@/lib/api-error'

const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID)

export async function POST(req: NextRequest) {
  try {
    const { credential } = await req.json()

    if (!credential) {
      return NextResponse.json({ message: 'Missing credential' }, { status: 400 })
    }

    if (!process.env.GOOGLE_CLIENT_ID) {
      return NextResponse.json({ message: 'Google OAuth not configured' }, { status: 503 })
    }

    let payload
    try {
      const ticket = await client.verifyIdToken({
        idToken: credential,
        audience: process.env.GOOGLE_CLIENT_ID,
      })
      payload = ticket.getPayload()
    } catch {
      return NextResponse.json({ message: 'Invalid Google token' }, { status: 401 })
    }

    if (!payload?.sub || !payload?.email) {
      return NextResponse.json({ message: 'Invalid Google token' }, { status: 401 })
    }

    // Sign-in links to an existing account by email, so the email must be
    // one Google has verified. Otherwise an unverified address could take
    // over someone else's account.
    if (payload.email_verified !== true) {
      return NextResponse.json({ message: 'Google email not verified' }, { status: 401 })
    }

    const result = await authService.loginWithGoogle({
      googleId: payload.sub,
      email: payload.email,
      name: payload.name ?? payload.email.split('@')[0],
      avatarUrl: payload.picture,
    })

    return NextResponse.json(result)
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.statusCode })
    }
    console.error('[google] Unexpected error:', error)
    return NextResponse.json({ message: 'Google authentication failed' }, { status: 500 })
  }
}
