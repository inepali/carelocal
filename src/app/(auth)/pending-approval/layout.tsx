import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Account under review',
  robots: { index: false, follow: false },
}

export default function PendingApprovalLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
