import type { MetadataRoute } from 'next';

const BASE = (process.env.NEXT_PUBLIC_WEB_URL ?? 'https://kanzhe.ir').replace(/\/+$/, '');

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/track/', '/artist/', '/album', '/albums', '/archive', '/podcasts', '/radio/', '/playlist/', '/install'],
        disallow: ['/admin', '/admin/', '/api/', '/profile', '/profile/', '/feed', '/room', '/room/', '/u/'],
      },
    ],
    sitemap: `${BASE}/sitemap.xml`,
  };
}
