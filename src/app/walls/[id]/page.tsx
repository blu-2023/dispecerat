import { prisma } from "@/lib/prisma";
import { getOrgId } from "@/lib/session";
import { notFound } from "next/navigation";
import VideoWallClient from "../../video-wall/client";
import { sliceForPart } from "../../video-wall/wall-layout";

export const dynamic = "force-dynamic";

export default async function WallLivePage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ part?: string; parts?: string }>;
}) {
  const orgId = await getOrgId();
  const { id } = await params;
  const sp = await searchParams;
  const wall = await prisma.wallPage.findUnique({
    where: { id },
    include: {
      sites: {
        orderBy: { position: "asc" },
        include: {
          site: {
            include: {
              cameras: { where: { enabled: true }, orderBy: { position: "asc" } },
            },
          },
        },
      },
    },
  });
  if (!wall || wall.organizationId !== orgId) notFound();

  // Flatten cameras across all attached sites, in (site position, camera position) order.
  const allCameras = wall.sites.flatMap(ws =>
    ws.site.cameras.map(c => ({
      id: c.id,
      name: c.name,
      position: c.position,
      monitor: c.monitor,
      siteLabel: `${ws.site.code} · ${ws.site.name}`,
    }))
  );

  // The desktop app opens one window per monitor with ?part=i&parts=n.
  const cameras = sliceForPart(allCameras, wall.cols * wall.rows, sp);

  return (
    <VideoWallClient
      cameras={cameras}
      cols={wall.cols}
      rows={wall.rows}
      proxyBase={process.env.NEXT_PUBLIC_STREAM_PROXY || ""}
    />
  );
}
