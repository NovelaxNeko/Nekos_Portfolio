'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Fades content in as it scrolls into view.
 *
 * Also reveals anything already scrolled past, so landing on a #hash link does
 * not leave everything above it stuck invisible - and gives up entirely under
 * prefers-reduced-motion.
 */
export default function Reveal({
    children,
    as: Tag = 'div',
    className = '',
    ...rest
}: {
    children?: React.ReactNode;
    as?: 'div' | 'section' | 'hr';
    className?: string;
} & React.HTMLAttributes<HTMLElement>) {
    const ref = useRef<HTMLElement>(null);
    const [visible, setVisible] = useState(false);

    useEffect(() => {
        const el = ref.current;
        if (!el) return;

        if (
            window.matchMedia('(prefers-reduced-motion: reduce)').matches
            || !('IntersectionObserver' in window)
        ) {
            queueMicrotask(() => setVisible(true));
            return;
        }

        const io = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    const alreadyPassed = entry.boundingClientRect.bottom < 0;
                    if (entry.isIntersecting || alreadyPassed) {
                        setVisible(true);
                        io.disconnect();
                    }
                }
            },
            { rootMargin: '0px 0px -12% 0px', threshold: 0.08 },
        );

        io.observe(el);
        return () => io.disconnect();
    }, []);

    const classes = [className, visible ? 'is-visible' : ''].filter(Boolean).join(' ');

    // @ts-expect-error - ref type varies by tag, all are HTMLElement at runtime
    return <Tag ref={ref} className={classes} {...rest}>{children}</Tag>;
}
