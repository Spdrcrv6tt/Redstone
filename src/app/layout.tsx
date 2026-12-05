import type { Metadata, Viewport } from "next";
import "katex/dist/katex.min.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Redstone",
  description: "Private chat with the models on your own PC.",
  icons: { icon: "/brand/mark.svg", apple: "/brand/mark.png" },
  appleWebApp: { capable: true, statusBarStyle: "default", title: "Redstone" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafafa" },
    { media: "(prefers-color-scheme: dark)", color: "#1c1c1c" },
  ],
};

/** Applies the saved theme before first paint so dark mode never flashes white. */
const themeScript = `try{var s=JSON.parse(localStorage.getItem("redstone-settings-v2")||"{}").state||{};var t=s.theme||"system";if(t==="system")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.dataset.theme=t;document.documentElement.style.colorScheme=t}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
