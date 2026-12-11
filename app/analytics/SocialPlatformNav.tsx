import Link from 'next/link';

export function SocialPlatformNav({ active }: { active: 'instagram' | 'facebook' }) {
  return <nav className="analytics-tabs" aria-label="Social media platform">
    <Link href="/analytics/instagram" aria-current={active === 'instagram' ? 'page' : undefined} prefetch={false}>Instagram</Link>
    <Link href="/analytics/facebook" aria-current={active === 'facebook' ? 'page' : undefined} prefetch={false}>Facebook</Link>
  </nav>;
}
