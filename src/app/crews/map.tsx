"use client";

import { useEffect, useRef } from "react";
import "leaflet/dist/leaflet.css";
import type { Map as LMap, LayerGroup } from "leaflet";

export type MapCrew = { id: string; name: string; status: string; lat: number | null; lng: number | null; stale: boolean };
export type MapSite = { id: string; code: string; name: string; lat: number | null; lng: number | null; alert?: boolean };
export type MapLine = { crewId: string; siteId: string };

// Tiles: OpenStreetMap by default; set NEXT_PUBLIC_MAP_TILES for a local tile server.
const TILES = process.env.NEXT_PUBLIC_MAP_TILES || "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const STATUS_COLOR: Record<string, string> = { AVAILABLE: "#16a34a", DISPATCHED: "#f59e0b", ON_SITE: "#dc2626", OFF: "#6b7280" };

export default function CrewMap({ crews, sites, lines }: { crews: MapCrew[]; sites: MapSite[]; lines: MapLine[] }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<LMap | null>(null);
  const layer = useRef<LayerGroup | null>(null);
  const fitted = useRef(false);
  const lRef = useRef<typeof import("leaflet") | null>(null);

  useEffect(() => {
    let off = false;
    import("leaflet").then(L => {
      if (off || !el.current || map.current) return;
      lRef.current = L;
      map.current = L.map(el.current, { center: [45.9, 24.9], zoom: 7 });
      L.tileLayer(TILES, { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map.current);
      layer.current = L.layerGroup().addTo(map.current);
      draw();
    });
    return () => { off = true; map.current?.remove(); map.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { draw(); });

  function draw() {
    const L = lRef.current;
    if (!L || !map.current || !layer.current) return;
    layer.current.clearLayers();
    const pts: [number, number][] = [];
    const siteById = new Map(sites.map(s => [s.id, s]));
    for (const s of sites) {
      if (s.lat == null || s.lng == null) continue;
      pts.push([s.lat, s.lng]);
      L.circleMarker([s.lat, s.lng], {
        radius: s.alert ? 10 : 7, color: "#fff", weight: 2, fillColor: s.alert ? "#dc2626" : "#2563eb", fillOpacity: 1,
      }).bindTooltip(`${s.code} · ${s.name}`, { direction: "top" }).addTo(layer.current);
    }
    for (const c of crews) {
      if (c.lat == null || c.lng == null) continue;
      pts.push([c.lat, c.lng]);
      for (const ln of lines.filter(l => l.crewId === c.id)) {
        const s = siteById.get(ln.siteId);
        if (s?.lat != null && s.lng != null) {
          L.polyline([[c.lat, c.lng], [s.lat, s.lng]], { color: "#f59e0b", weight: 2, dashArray: "6 6" }).addTo(layer.current);
        }
      }
      L.circleMarker([c.lat, c.lng], {
        radius: 9, color: "#111", weight: 2, fillColor: STATUS_COLOR[c.status] ?? "#6b7280", fillOpacity: c.stale ? 0.4 : 1,
      }).bindTooltip(`${c.name}${c.stale ? " (poziție veche)" : ""}`, { permanent: true, direction: "right", offset: [10, 0] }).addTo(layer.current);
    }
    if (!fitted.current && pts.length) {
      fitted.current = true;
      if (pts.length === 1) map.current.setView(pts[0], 14);
      else map.current.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 15 });
    }
  }

  return <div ref={el} className="h-[480px] w-full rounded-lg border z-0" />;
}
