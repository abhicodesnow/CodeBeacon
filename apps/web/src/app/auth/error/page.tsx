import Link from 'next/link';

export const metadata = { title: 'Sign-in failed · CodeBeacon' };

export default async function AuthErrorPage({
  searchParams,
}: {
  searchParams: Promise<{ message?: string | string[] }>;
}) {
  const { message } = await searchParams;
  const text = (Array.isArray(message) ? message[0] : message)?.slice(0, 300) || 'Something went wrong while signing you in.';

  return (
    <main className="min-h-screen flex items-center justify-center bg-black text-gray-200 px-4">
      <div className="max-w-md w-full bg-[#0a0a0a] border border-gray-800 rounded-2xl p-8 space-y-4 text-center">
        <h1 className="text-xl font-bold text-white">Sign-in failed</h1>
        <p className="text-sm text-red-300 break-words">{text}</p>
        <p className="text-xs text-gray-500">
          If you used GitHub or Google, check that this site&apos;s URL is listed under Redirect URLs in your Supabase
          project&apos;s Authentication settings.
        </p>
        <Link href="/" className="inline-block bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold px-5 py-2 rounded-lg">
          Back to CodeBeacon
        </Link>
      </div>
    </main>
  );
}
