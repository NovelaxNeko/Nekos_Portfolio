'use client';

import { useState } from 'react';

export interface Build {
    id: string;
    title: string;
    views: string;
}

/**
 * Click-to-play facade for a YouTube showcase.
 *
 * Nine eager iframes would boot nine players on page load. This renders a
 * thumbnail and only mounts the real embed once someone actually clicks.
 */
export default function BuildCard({ build }: { build: Build }) {
    const [playing, setPlaying] = useState(false);
    // Videos without a maxres thumbnail still return HTTP 200 - YouTube just
    // serves a 120x90 grey placeholder. So check the decoded size on load
    // rather than waiting for an error event that never fires.
    const [thumb, setThumb] = useState(
        `https://i.ytimg.com/vi/${build.id}/maxresdefault.jpg`,
    );

    return (
        <li className="build">
            {playing ? (
                <iframe
                    src={`https://www.youtube-nocookie.com/embed/${build.id}?autoplay=1&rel=0&modestbranding=1`}
                    title={`${build.title} showcase`}
                    allow="accelerometer; autoplay; encrypted-media; fullscreen; gyroscope; picture-in-picture"
                />
            ) : (
                <button
                    className="thumb"
                    type="button"
                    onClick={() => setPlaying(true)}
                    aria-label={`Play the ${build.title} showcase`}
                >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                        src={thumb}
                        alt=""
                        width={480}
                        height={270}
                        loading="lazy"
                        onLoad={(e) => {
                            if (e.currentTarget.naturalWidth > 0 && e.currentTarget.naturalWidth <= 120) {
                                setThumb(`https://i.ytimg.com/vi/${build.id}/hqdefault.jpg`);
                            }
                        }}
                        onError={() => setThumb(`https://i.ytimg.com/vi/${build.id}/hqdefault.jpg`)}
                    />
                    <span className="play">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                    </span>
                </button>
            )}
            <p className="meta">
                <b>{build.title}</b>
                <span>{build.views}</span>
            </p>
        </li>
    );
}
