import type { Metadata } from "next";
import { Providers } from "@/components/Providers";
import { CodeShell } from "@/components/code/CodeShell";
import "./code.css";

export const metadata: Metadata = { title: "Redstone Code" };

export default function CodeLayout({ children }: { children: React.ReactNode }) {
  return (
    <Providers>
      <CodeShell>{children}</CodeShell>
    </Providers>
  );
}
