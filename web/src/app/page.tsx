import BuildCard, { type Build } from '@/components/BuildCard';
import Link from 'next/link';
import RequestForm from '@/components/RequestForm';
import MyRequests from '@/components/MyRequests';
import Reveal from '@/components/Reveal';
import type { Availability } from '@/lib/api';

// Availability controls both the visible badge and whether requests are open,
// so every page request must read the current value rather than a cached copy.
export const dynamic = 'force-dynamic';

const FALLBACK: Availability = {
    status: 'unavailable',
    message: 'Not Available',
    acceptingRequests: false,
};

/**
 * Fetched on the server so the badge is correct in the initial HTML - no flash
 * of the wrong state. Fails soft: if NN-API is down the page still renders and
 * simply hides the form.
 */
async function loadAvailability(): Promise<Availability> {
    try {
        const internalApi = process.env.API_INTERNAL_BASE ?? 'http://127.0.0.1:8080';
        const res = await fetch(`${internalApi.replace(/\/$/, '')}/api/availability`, {
            cache: 'no-store',
        });
        if (!res.ok) return FALLBACK;
        return (await res.json()) as Availability;
    } catch {
        return FALLBACK;
    }
}

const BUILDS: Build[] = [
    { id: 'QLZapqdB9JM', title: 'Weazel PD', views: '106K views' },
    { id: 'dlT-Wz_7YJY', title: 'Fire Department', views: '75K views' },
    { id: 'BpEzDDrY_z0', title: 'U.S. Marshal HQ', views: '39K views' },
    { id: 'mmGSXZMjvFQ', title: 'Neko Nightclub', views: '39K views' },
    { id: '4HZwsdTyIkE', title: 'Ambulance Central', views: '24K views' },
    { id: 'WBtOKZu0ZOo', title: 'Paleto Fire Dept', views: '15K views' },
    { id: 'GLgnGkawr4s', title: 'Lightbar Store', views: '4.9K views' },
    { id: 'kv4l2DdApYs', title: '24/7 Store', views: '4.9K views' },
    { id: 'DUOSrde7mE0', title: 'Sandy PD & Impound', views: '2.3K views' },
];

const MODELS = [
    { id: '6b77051877334147bd7d23030fa8b9ad', title: 'Mech', tag: 'Hard surface' },
    { id: 'c958ada29ef94995a1a093a9538d5ef7', title: 'Fusion Blade', tag: 'Weapon' },
    { id: '78e3ec586ca44960b3bcce48e29893ba', title: 'War Hammer', tag: 'Weapon' },
    { id: 'd12438bf930f41be8f59a30924460d3c', title: 'Sepura STP9000', tag: 'Prop' },
    { id: 'e4f9443ac7bd4444972d5ea4f46a52bc', title: 'Ammo Box', tag: 'Prop' },
    { id: '66ef0e22f3b84ba1a498335e570a1aac', title: 'Fanergy Fire Fan', tag: 'Prop' },
    { id: '0c47fb87f54b42caa4f9223ccffbac07', title: 'Drager Alcometer', tag: 'Prop' },
    { id: '818b3bb1c9a5486baede98ef7723c6b4', title: 'Speed Radar', tag: 'Prop' },
    { id: '4a0dc9b6675341109d0e2115dba5de04', title: 'Emergency Panels', tag: 'Prop set' },
    { id: 'fc73d721aa3f42548df79bf33f69ec2a', title: 'Snøgg Emergency Bag', tag: 'Prop' },
    { id: 'b673e07ab74448eebcff0885dd8c057b', title: 'Emergency Radio', tag: 'Prop' },
];

const CLIENTS = [
    { href: 'https://www.youtube.com/@MrBeastGaming', img: 'mrbeast', name: 'MrBeast Gaming', role: '3D Artist (Environmental)', views: '184.8M' },
    { href: 'https://www.youtube.com/@Karl', img: 'karljacobs', name: 'Karl Jacobs', role: '3D Artist (Environmental)', views: '4.75M' },
    { href: 'https://www.youtube.com/@NolanHansen/videos', img: 'nolanhansen', name: 'Nolan Hansen', role: 'Lead 3D Artist', views: '3.8M' },
    { href: 'https://www.youtube.com/@TEAMNXP/videos', img: 'nxp', name: 'Team NXP', role: 'Founder & 3D Artist', views: '358K' },
];

const SOCIALS = [
    { href: 'https://novelaxneko.artstation.com/', img: 'artstation', label: 'ArtStation' },
    { href: 'https://sketchfab.com/Christopfer.Dahl', img: 'sketchfab', label: 'Sketchfab' },
    { href: 'https://www.linkedin.com/in/chris-dahl-626389212/', img: 'linkedin', label: 'LinkedIn' },
    { href: 'https://ytjobs.co/talent/profile/274223', img: 'ytjobs', label: 'YT Jobs' },
];

function currentAge(): number {
    const born = new Date('2000-01-29');
    const now = new Date();
    let age = now.getFullYear() - born.getFullYear();
    const m = now.getMonth() - born.getMonth();
    if (m < 0 || (m === 0 && now.getDate() < born.getDate())) age--;
    return age;
}

export default async function Home() {
    const availability = await loadAvailability();
    const year = new Date().getFullYear();

    return (
        <>
            <nav className="nav">
                <div className="wrap">
                    <a className="nav-brand" href="#top">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/img/nekoavatar-static.webp" alt="" width={30} height={30} />
                        <span>NovelaxNeko</span>
                    </a>
                    <ul className="nav-links">
                        <li><a href="#about">About</a></li>
                        <li><a href="#clients">Clients</a></li>
                        <li><a href="#builds">Builds</a></li>
                        <li><a href="#work">Models</a></li>
                        <li><a href="#contact">Contact</a></li>
                    </ul>
                </div>
            </nav>

            <main id="top">
                {/* ------------------------------------------------------ hero */}
                <header className="wrap hero">
                    <div className="avatar">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                            src="/img/nekoavatar.webp"
                            alt="Illustrated cat-eared avatar of Chris Dahl"
                            width={300}
                            height={300}
                            fetchPriority="high"
                        />
                    </div>

                    <p className="badge" data-status={availability.status}>
                        <span className="dot" /> {availability.message}
                    </p>

                    <h1>Chris Dahl</h1>
                    <p className="handle">NovelaxNeko</p>

                    <p className="role">
                        <span>Freelance 3D Artist</span>
                        <span className="sep" aria-hidden="true" />
                        <span>
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <path d="M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z" />
                            </svg>
                            {' '}Bergen, Norway
                        </span>
                    </p>

                    <p className="trust">
                        <b>195M+ views</b> on 3D work for MrBeast Gaming, Karl &amp; Nolan Hansen
                    </p>

                    <div className="actions">
                        <a className="btn btn-primary" href="#contact">Work with me</a>
                        <a className="btn btn-ghost" href="#work">View the work</a>
                    </div>

                    <ul className="socials">
                        {SOCIALS.map((s) => (
                            <li key={s.label}>
                                <a href={s.href} target="_blank" rel="noopener noreferrer">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img src={`/img/icons/${s.img}.webp`} alt="" width={42} height={42} loading="lazy" />
                                    {s.label}
                                </a>
                            </li>
                        ))}
                    </ul>
                </header>

                <Reveal as="hr" className="line" />

                {/* ----------------------------------------------------- about */}
                <Reveal as="section" className="section wrap" id="about">
                    <div className="section-head">
                        <p className="eyebrow">About</p>
                        <h2 className="section-title">Ten years of making things in 3D</h2>
                    </div>

                    <div className="about-grid">
                        <div className="prose">
                            <p>
                                Hello! My name is Chris, a {currentAge()} year old{' '}
                                <strong>self-taught game and 3D artist</strong> based in Bergen, Norway. I got into
                                3D design through an interest in Grand Theft Auto V modding, and it turned into a
                                career.
                            </p>
                            <p>
                                I started learning <strong>Blender</strong> and <strong>Substance Painter</strong>{' '}
                                back in 2015 and they are still the two programs I know best. I also have solid
                                experience with <strong>Unreal Engine</strong>.
                            </p>
                            <p>
                                I did the <strong>3D visualisation for the GTA V content</strong> on{' '}
                                <strong>MrBeast Gaming</strong>, <strong>Karl</strong> and{' '}
                                <strong>Nolan Hansen</strong> - work that has been seen over{' '}
                                <strong>195 million times</strong>. These days I run <strong>Team NXP</strong>,
                                building custom GTA V MLO interiors for FiveM roleplay servers, and I take on
                                freelance work alongside it.
                            </p>
                        </div>

                        <div>
                            <ul className="stats">
                                <li className="stat"><b>195M+</b><span>Views on my work</span></li>
                                <li className="stat"><b>10+</b><span>Years in 3D</span></li>
                                <li className="stat"><b>16</b><span>GTA V interiors</span></li>
                                <li className="stat"><b>4</b><span>Client channels</span></li>
                            </ul>

                            <p className="tools-title">Toolkit</p>
                            <ul className="tools">
                                {['Blender', 'Substance Painter', 'Unreal Engine', 'GTA V / FiveM MLO',
                                    'Hard-surface modelling', 'PBR texturing', 'Game-ready assets'].map((t) => (
                                    <li key={t}>{t}</li>
                                ))}
                            </ul>
                        </div>
                    </div>
                </Reveal>

                <Reveal as="hr" className="line" />

                {/* --------------------------------------------------- clients */}
                <Reveal as="section" className="section wrap" id="clients">
                    <div className="section-head">
                        <p className="eyebrow">Clients</p>
                        <h2 className="section-title">Places I work &amp; worked at</h2>
                        <p className="section-sub">
                            Channels I have made 3D work for, and how far that work has travelled.
                            Team NXP is where I am now; the rest is past work.
                        </p>
                    </div>

                    <ul className="clients">
                        {CLIENTS.map((c) => (
                            <li key={c.name}>
                                <a href={c.href} target="_blank" rel="noopener noreferrer">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img src={`/img/icons/${c.img}.webp`} alt={`${c.name} logo`} width={74} height={74} loading="lazy" />
                                    <b>{c.name}</b>
                                    <span>{c.role}</span>
                                    <em className="views">{c.views}<small>views on my work</small></em>
                                </a>
                            </li>
                        ))}
                    </ul>
                </Reveal>

                <Reveal as="hr" className="line" />

                {/* ---------------------------------------------------- builds */}
                <Reveal as="section" className="section wrap" id="builds">
                    <div className="section-head">
                        <p className="eyebrow">Environments</p>
                        <h2 className="section-title">GTA V interiors for Team NXP</h2>
                        <p className="section-sub">
                            Custom MLO interiors built for FiveM roleplay servers - police departments, fire
                            stations, shops and nightclubs. Click any one to play the showcase.
                        </p>
                    </div>

                    <ul className="builds">
                        {BUILDS.map((b) => <BuildCard key={b.id} build={b} />)}
                    </ul>

                    <p className="work-more">
                        <a className="btn btn-ghost" href="https://www.youtube.com/@TEAMNXP/videos" target="_blank" rel="noopener noreferrer">
                            All 16 builds on YouTube
                        </a>
                    </p>
                </Reveal>

                <Reveal as="hr" className="line" />

                {/* ----------------------------------------------------- models */}
                <Reveal as="section" className="section wrap" id="work">
                    <div className="section-head">
                        <p className="eyebrow">Selected work</p>
                        <h2 className="section-title">Models you can spin</h2>
                        <p className="section-sub">Drag any model to orbit it. Everything here is live from Sketchfab.</p>
                    </div>

                    <div className="work-grid">
                        {MODELS.map((m) => (
                            <figure className="model" key={m.id}>
                                <iframe
                                    title={m.title}
                                    loading="lazy"
                                    allow="autoplay; fullscreen; xr-spatial-tracking"
                                    src={`https://sketchfab.com/models/${m.id}/embed?ui_theme=dark`}
                                />
                                <figcaption>{m.title} <span>{m.tag}</span></figcaption>
                            </figure>
                        ))}
                    </div>

                    <p className="work-more">
                        <a className="btn btn-ghost" href="https://novelaxneko.artstation.com/" target="_blank" rel="noopener noreferrer">
                            More on ArtStation
                        </a>
                    </p>
                </Reveal>

                <Reveal as="hr" className="line" />

                {/* ---------------------------------------------------- contact */}
                <Reveal as="section" className="section wrap" id="contact">
                    <div className="contact-card">
                        <p className="eyebrow">Contact</p>
                        <h2 className="section-title">Got a project in mind?</h2>
                        <p>
                            I take on freelance 3D work - props, hard-surface models, environments and
                            game-ready assets. Tell me what you need and I will get back to you.
                        </p>

                        {/*
                          No email anywhere: everything happens on the site. The
                          sender gets a private link to their own thread and both
                          sides talk there, so there is no address to scrape and
                          no reply lost to a spam folder.
                        */}
                        <MyRequests />

                        {availability.acceptingRequests
                            ? <RequestForm />
                            : (
                                <p className="contact-closed">
                                    Not taking new requests right now. Check back soon.
                                </p>
                            )}
                    </div>
                </Reveal>
            </main>

            <footer className="footer">
                <div className="wrap">
                    <p>&copy; {year} Chris Dahl - NovelaxNeko</p>
                    <p>Built in Bergen, Norway</p>
                    <p><Link href="/privacy">Privacy</Link></p>
                    {/* Discreet on purpose: findable by you, not an invitation
                        to everyone else. The panel is protected by the API, not
                        by this link being hidden. */}
                    <p><Link className="admin-link" href="/admin" rel="nofollow">Admin</Link></p>
                </div>
            </footer>
        </>
    );
}
