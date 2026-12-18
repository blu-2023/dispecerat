import CrewClient from "./client";

export const dynamic = "force-dynamic";

// Crew phone page (no login): position, current intervention, buttons.
export default async function CrewPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <CrewClient token={token} />;
}
