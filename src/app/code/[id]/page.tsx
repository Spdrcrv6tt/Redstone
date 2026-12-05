import { SessionView } from "@/components/code/SessionView";

export default async function CodeSessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SessionView key={id} id={id} />;
}
