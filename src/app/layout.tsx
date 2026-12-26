import type { Metadata } from "next";
import { Heebo, Geist_Mono } from "next/font/google";
import "./globals.css";

import { AuthProvider } from "@/components/AuthContext";
import { Toaster } from "@/components/Toaster";
import { APP_FULL_NAME, APP_NAME } from "@/lib/brand";

// פונט עברי נוח לקריאה
const heebo = Heebo({
  variable: "--font-heebo",
  subsets: ["hebrew", "latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: APP_FULL_NAME,
  applicationName: APP_NAME,
  appleWebApp: { title: APP_NAME },
  description: "מערכת לניהול מכירת ספרי לימוד למוסדות – הזמנות, רכש, מלאי, שקיות, משלוחים וכספים",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="he"
      dir="rtl"
      className={`${heebo.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <AuthProvider>{children}</AuthProvider>
        <Toaster />
      </body>
    </html>
  );
}
