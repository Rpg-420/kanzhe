import { redirect } from 'next/navigation';

/**
 * The library used to live at /library; the live shell calls it «کتابخانه من»
 * and opens it at /profile. Old links and bookmarks land here, so forward them
 * instead of answering 404.
 */
export default function LibraryRedirectPage() {
  redirect('/profile');
}
