import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BRANDING, normalizeBranding } from './config';

test('normalizeBranding falls back to safe defaults on invalid colors and XSS URLs', () => {
  const dirty = {
    brandName: '   ',
    accentColor: 'red; background: url(javascript:alert(1))',
    secondaryColor: '#FFF',
    logoDarkUrl: 'javascript:alert(1)',
    logoLightUrl: 'data:text/html,<script>alert(1)</script>',
    faviconUrl: 'https://cdn.example.com/favicon.png',
    socialLinks: {
      telegram: 'https://t.me/jamiomusic',
      instagram: 'javascript:void(0)',
      github: 'https://github.com/jamiomusic',
      website: 'ftp://internal.local/file',
    },
  };

  const clean = normalizeBranding(dirty);
  assert.equal(clean.brandName, DEFAULT_BRANDING.brandName);
  assert.equal(clean.accentColor, DEFAULT_BRANDING.accentColor);
  assert.equal(clean.secondaryColor, DEFAULT_BRANDING.secondaryColor);
  assert.equal(clean.logoDarkUrl, DEFAULT_BRANDING.logoDarkUrl);
  assert.equal(clean.logoLightUrl, DEFAULT_BRANDING.logoLightUrl);
  assert.equal(clean.faviconUrl, 'https://cdn.example.com/favicon.png');
  assert.equal(clean.socialLinks.telegram, 'https://t.me/jamiomusic');
  assert.equal(clean.socialLinks.instagram, '');
  assert.equal(clean.socialLinks.github, 'https://github.com/jamiomusic');
  assert.equal(clean.socialLinks.website, '');
});

test('normalizeBranding accepts valid hex colors, relative paths, and custom Persian copy', () => {
  const clean = normalizeBranding({
    brandName: 'آوای نو',
    accentColor: '#FF5500',
    secondaryColor: '#00AAFF',
    logoDarkUrl: '/custom-logo.svg',
    heroTitle: 'موزیک بدون مرز',
    footerText: 'تمامی حقوق محفوظ است',
  });

  assert.equal(clean.brandName, 'آوای نو');
  assert.equal(clean.accentColor, '#ff5500');
  assert.equal(clean.secondaryColor, '#00aaff');
  assert.equal(clean.logoDarkUrl, '/custom-logo.svg');
  assert.equal(clean.heroTitle, 'موزیک بدون مرز');
  assert.equal(clean.footerText, 'تمامی حقوق محفوظ است');
});
