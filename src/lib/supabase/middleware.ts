import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { getDomainKey, type DomainKey } from '@/lib/domain-config'
import { siteUrl } from '@/lib/site'
import { isApproved, PENDING_APPROVAL_PATH } from '@/lib/account-approval'
import { canAccessDomain, WRONG_DOMAIN_ERROR, ACCOUNT_DISABLED_ERROR, CENTER_DISABLED_ERROR } from '@/lib/supabase/user-domain'

export async function updateSession(request: NextRequest) {
  const host = request.headers.get('host') || ''
  const domainKey = getDomainKey(host)
  const homePath = `/${domainKey}`

  // SEO: each vertical's landing page lives only at "/" of its own domain.
  // /childcare, /healthcare and /senior are internal paths (see the rewrite below),
  // so a direct visit is redirected instead of serving duplicate content.
  const vertical = request.nextUrl.pathname.replace(/\/$/, '')
  if (vertical === '/childcare' || vertical === '/healthcare' || vertical === '/senior') {
    const target = vertical.slice(1) as DomainKey
    const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)
    if (target === domainKey) {
      const url = request.nextUrl.clone()
      url.pathname = '/'
      return NextResponse.redirect(url, 308)
    }
    if (!isLocal) {
      return NextResponse.redirect(new URL('/', siteUrl(target)), 308)
    }
  }

  let supabaseResponse = request.nextUrl.pathname === '/'
    ? NextResponse.rewrite(new URL(homePath, request.url), {
        request,
      })
    : NextResponse.next({
        request,
      })

  // Anonymous visitors and bots carry no Supabase auth cookie, so there is no session to read or refresh.
  // Skip creating a client for them: most public traffic then costs almost no CPU here.
  const hasSession = request.cookies.getAll().some(({ name }) => name.startsWith('sb-') && name.includes('-auth-token'))
  if (!hasSession) {
    const inAnonArea = (area: string) => request.nextUrl.pathname === area || request.nextUrl.pathname.startsWith(`${area}/`)
    if (inAnonArea('/center') || inAnonArea('/staff') || inAnonArea('/admin')) {
      const url = request.nextUrl.clone()
      url.pathname = '/login'
      url.searchParams.set('redirect', request.nextUrl.pathname)
      return NextResponse.redirect(url)
    }
    return supabaseResponse
  }

  // Create an unauthenticated supabase client
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kfjpsucszngvsnacjscq.supabase.co',
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImtmanBzdWNzem5ndnNuYWNqc2NxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU5NjM5NjIsImV4cCI6MjA5MTUzOTk2Mn0.gFy0P-2A4YO3TgGOkhYXtPheXTP0DuQ6wcunftAELc0',
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => request.cookies.set(name, value))
          supabaseResponse = request.nextUrl.pathname === '/'
            ? NextResponse.rewrite(new URL(homePath, request.url), {
                request,
              })
            : NextResponse.next({
                request,
              })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const {
    data: { user },
  } = await supabase.auth.getUser()

  // An area is the path itself or anything under it: '/center' and '/center/jobs', but not the public '/centers/<handle>'
  const inArea = (area: string) => request.nextUrl.pathname === area || request.nextUrl.pathname.startsWith(`${area}/`)
  const isCenterRoute = inArea('/center')
  const isStaffRoute = inArea('/staff')
  const isAdminRoute = inArea('/admin')

  // 1. Basic Auth Protection
  if ((isCenterRoute || isStaffRoute || isAdminRoute) && !user) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    url.searchParams.set('redirect', request.nextUrl.pathname)
    return NextResponse.redirect(url)
  }

  // 2. Role-Based Protection for Super Admin
  if (isAdminRoute && user?.app_metadata?.is_super_admin !== true) {
    const url = request.nextUrl.clone()
    url.pathname = '/login' // Or a "forbidden" page
    return NextResponse.redirect(url)
  }

  // 2b. Disabled accounts and centers (set by a super admin). Super admins are never locked out.
  const isMobilePortal = inArea('/mobile') && request.nextUrl.pathname !== '/mobile/login'
  if (user && user.app_metadata?.is_super_admin !== true && (isCenterRoute || isStaffRoute || isMobilePortal)) {
    let disabledError: string | null = user.app_metadata?.disabled === true ? ACCOUNT_DISABLED_ERROR : null

    if (!disabledError && isCenterRoute) {
      const { data: membership } = await supabase
        .from('center_admins')
        .select('centers(is_active)')
        .eq('user_id', user.id)
        .limit(1)
        .maybeSingle()
      const center = membership?.centers as { is_active?: boolean } | { is_active?: boolean }[] | null | undefined
      const active = Array.isArray(center) ? center[0]?.is_active : center?.is_active
      if (active === false) disabledError = CENTER_DISABLED_ERROR
    }

    if (disabledError) {
      await supabase.auth.signOut()
      const url = request.nextUrl.clone()
      url.pathname = isMobilePortal ? '/mobile/login' : '/login'
      url.search = ''
      url.searchParams.set('error', disabledError)
      const redirect = NextResponse.redirect(url)
      supabaseResponse.cookies.getAll().forEach(cookie => redirect.cookies.set(cookie))
      return redirect
    }
  }

  // 2c. Approval gate: new sign-ups wait on /pending-approval until a super admin approves them.
  // getUser() above reads the account from the auth server, so an approval takes effect on the next request.
  if (user && !isApproved(user) && (isCenterRoute || isStaffRoute || isMobilePortal)) {
    const url = request.nextUrl.clone()
    url.pathname = PENDING_APPROVAL_PATH
    url.search = ''
    const redirect = NextResponse.redirect(url)
    supabaseResponse.cookies.getAll().forEach(cookie => redirect.cookies.set(cookie))
    return redirect
  }

  // 3. Vertical Lock: accounts may only use the vertical (childcare/healthcare/senior) they signed up on
  const isMobileRoute = inArea('/mobile') && request.nextUrl.pathname !== '/mobile/login'
  if (user && (isCenterRoute || isStaffRoute || isMobileRoute)) {
    const siteDomain = domainKey
    if (!(await canAccessDomain(supabase, user, siteDomain))) {
      await supabase.auth.signOut()
      const url = request.nextUrl.clone()
      url.pathname = isMobileRoute ? '/mobile/login' : '/login'
      url.search = ''
      url.searchParams.set('error', WRONG_DOMAIN_ERROR)
      const redirect = NextResponse.redirect(url)
      // Carry the cleared session cookies onto the redirect.
      supabaseResponse.cookies.getAll().forEach(cookie => redirect.cookies.set(cookie))
      return redirect
    }
  }

  return supabaseResponse
}
