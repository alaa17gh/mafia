// Hand-drawn line emblems for each role and phase. stroke = currentColor.
const P = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round' }

const paths = {
  mafia: (
    <>
      <path d="M8 31c4.5 2.2 9.8 3.3 16 3.3S35.5 33.2 40 31" />
      <path d="M13.5 30 15.6 18c.4-2.5 2.6-4.3 5.1-4.3h6.6c2.5 0 4.7 1.8 5.1 4.3L34.5 30" />
      <path d="M15 24.5h18" />
      <path d="M24 13.7v-2" />
    </>
  ),
  godfather: (
    <>
      <circle cx="24" cy="29" r="9.5" />
      <path d="M18.5 19.5 21 12h6l2.5 7.5" />
      <path d="M21 12l3 4 3-4" />
      <circle cx="24" cy="29" r="4.5" />
    </>
  ),
  doctor: (
    <>
      <path d="M24 39s-13-7.6-13-17.3A7 7 0 0 1 24 18a7 7 0 0 1 13 3.7C37 31.4 24 39 24 39Z" />
      <path d="M24 23.5v8M20 27.5h8" />
    </>
  ),
  detective: (
    <>
      <circle cx="21" cy="21" r="9" />
      <path d="M27.6 27.6 37 37" />
      <path d="M16.5 19a5 5 0 0 1 4-3.5" />
    </>
  ),
  bettor: (
    <>
      <rect x="10" y="10" width="28" height="28" rx="6" />
      <circle cx="17.5" cy="17.5" r="1.6" fill="currentColor" />
      <circle cx="24" cy="24" r="1.6" fill="currentColor" />
      <circle cx="30.5" cy="30.5" r="1.6" fill="currentColor" />
      <circle cx="30.5" cy="17.5" r="1.6" fill="currentColor" />
      <circle cx="17.5" cy="30.5" r="1.6" fill="currentColor" />
    </>
  ),
  jester: (
    <>
      <path d="M10 33c3-9 5-15 4-21 4 3 7 8 10 14 3-6 6-11 10-14-1 6 1 12 4 21Z" />
      <path d="M10 33h28v4H10z" />
      <circle cx="14" cy="10" r="1.8" />
      <circle cx="34" cy="10" r="1.8" />
      <circle cx="24" cy="24" r="1.8" />
    </>
  ),
  citizen: (
    <>
      <path d="M12 22 24 12l12 10" />
      <path d="M15 20v17h18V20" />
      <path d="M21 37v-8h6v8" />
    </>
  ),
  night: <path d="M30 10a14 14 0 1 0 8 23 12 12 0 0 1-8-23Z" />,
  day: (
    <>
      <circle cx="24" cy="24" r="7" />
      <path d="M24 9v4M24 35v4M9 24h4M35 24h4M13.4 13.4l2.8 2.8M31.8 31.8l2.8 2.8M13.4 34.6l2.8-2.8M31.8 16.2l2.8-2.8" />
    </>
  ),
  vote: (
    <>
      <path d="M12 22h24l-2 16H14Z" />
      <path d="M18 22l3-10 9 3-2 7" />
    </>
  ),
  ended: (
    <>
      <path d="M16 10h16v8a8 8 0 0 1-16 0Z" />
      <path d="M16 13h-4a4 4 0 0 0 4 6M32 13h4a4 4 0 0 1-4 6M24 26v6M18 38h12M20 32h8" />
    </>
  ),
  lobby: (
    <>
      <circle cx="24" cy="24" r="13" />
      <circle cx="24" cy="24" r="5" />
    </>
  ),
  knife: <path d="M12 36 30 18l4-6-6 4-18 18Zm16-16 6 6" />,
  crown: <path d="M10 34h28M12 30l-2-14 8 6 6-10 6 10 8-6-2 14Z" />,
  speaker: (
    <>
      <path d="M10 20h6l8-7v22l-8-7h-6Z" />
      <path d="M30 18a8 8 0 0 1 0 12M34 14a14 14 0 0 1 0 20" />
    </>
  ),
  mute: (
    <>
      <path d="M10 20h6l8-7v22l-8-7h-6Z" />
      <path d="M31 19l8 10M39 19l-8 10" />
    </>
  ),
  share: (
    <>
      <path d="M24 30V10M17 17l7-7 7 7" />
      <path d="M14 24v12h20V24" />
    </>
  ),
  lock: (
    <>
      <rect x="13" y="22" width="22" height="16" rx="3" />
      <path d="M17 22v-5a7 7 0 0 1 14 0v5" />
    </>
  ),
  exit: <path d="M20 12h-8v24h8M28 16l8 8-8 8M36 24H18" />,
  check: <path d="M12 25l8 8 16-17" />,
}

export default function Icon({ name, size = 24, className, title }) {
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} className={className} aria-hidden={title ? undefined : true} role={title ? 'img' : undefined} {...P}>
      {title && <title>{title}</title>}
      {paths[name]}
    </svg>
  )
}
