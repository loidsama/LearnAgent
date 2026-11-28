import React from 'react';

export function Icon({ name, size = 18 }) {
  const paths = {
    plus: <path d="M12 5v14M5 12h14" />,
    chat: <path d="M21 11a8 8 0 0 1-8 8H8l-5 3V11a9 9 0 0 1 18 0Z" />,
    folder: <path d="M3 7V5h6l2 3h10v12H3V7Z" />,
    send: (
      <>
        <path d="m4 12 16-8-6 17-3-7-7-2Z" />
        <path d="m11 14 9-10" />
      </>
    ),
    close: <path d="m6 6 12 12M18 6 6 18" />,
    settings: (
      <>
        <path d="M4 7h16M4 17h16" />
        <circle cx="9" cy="7" r="3" />
        <circle cx="15" cy="17" r="3" />
      </>
    ),
    memory: (
      <>
        <path d="M9 4C5 3 3 8 5 11c-3 4 0 8 4 8m6-15c4-1 6 4 4 7 3 4 0 8-4 8M12 3v18M8 8l4 2m4 4-4 2" />
      </>
    ),
    file: (
      <>
        <path d="M5 3h9l5 5v13H5Z" />
        <path d="M14 3v6h5M8 13h8M8 17h6" />
      </>
    ),
    screen: (
      <>
        <rect x="3" y="4" width="18" height="13" rx="2" />
        <path d="M8 21h8m-4-4v4" />
      </>
    ),
    copy: (
      <>
        <rect x="8" y="8" width="12" height="13" rx="2" />
        <path d="M16 8V3H3v13h5" />
      </>
    ),
    trash: (
      <>
        <path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7" />
      </>
    ),
    edit: (
      <>
        <path d="m5 15 11-11 4 4L9 19l-5 1Z" />
      </>
    ),
    book: (
      <>
        <path d="M12 5c-4-3-8-2-9-1v16c4-2 7-1 9 1 2-2 5-3 9-1V4c-4-2-7-1-9 1Zm0 0v16" />
      </>
    ),
    refresh: (
      <>
        <path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5" />
      </>
    ),
    stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
    crop: (
      <>
        <path d="M6 2v16h16" />
        <path d="M2 6h16v16" />
      </>
    ),
    image: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <circle cx="8.5" cy="9.5" r="1.5" />
        <path d="m4 18 5-5 4 4 3-3 4 4" />
      </>
    ),
    code: <path d="m8 6-6 6 6 6M16 6l6 6-6 6" />,
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] || paths.chat}
    </svg>
  );
}
