import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Super admin invitation',
  robots: { index: false, follow: false },
  referrer: 'no-referrer', // keep the invite token out of Referer headers
}

export default function SuperAdminInviteLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
