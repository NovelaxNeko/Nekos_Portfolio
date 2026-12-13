import type { Metadata } from 'next';
import '../admin.css';

export const metadata: Metadata = {
    title: 'Set up admin - NovelaxNeko',
    robots: { index: false, follow: false },
};

export default function SetupLayout({ children }: { children: React.ReactNode }) {
    return <>{children}</>;
}
