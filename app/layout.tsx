import type { ReactNode } from "react";

export const metadata = {
  title: "Article Summarizer",
  description: "Paste a URL, get a short summary. Next.js on Vercel + Supabase + Claude.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", maxWidth: 760, margin: "0 auto", padding: "24px 16px", lineHeight: 1.5 }}>
        {children}
      </body>
    </html>
  );
}
