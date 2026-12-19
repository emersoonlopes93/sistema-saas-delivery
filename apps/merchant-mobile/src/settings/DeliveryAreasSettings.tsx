import { useMemo, useRef, useState } from "react";
import { distanceBandWarnings, type DeliveryCoveragePreview, type DeliveryCheckoutSetup } from "@saas/contracts";
import { Link } from "react-router-dom";
import { Permissions } from "@saas/permissions";
import { randomId } from "../runtime";
import {
  CentsInput,
  DataState,
  Field,
  Message,
  Sheet,
  money,
  useApiMutation,
  useCan,
  useOnline,
  useResource,
} from "../ui/kit";
import {
  DEFAULT_CENTER,
  areaCreateIntent,
  buildDeliveryAreaPayload,
  computeGeoBounds,
  metersToSvgPixels,
  projectToSvg,
  unprojectFromSvg,
  type AreaDraft,
  type AreaShape,
  type LonLat,
  type Position,
  type SvgViewport,
} from "./delivery-areas-logic";
import { NoPermission, OfflineBanner, Section, SettingsHeader } from "./SettingsShell";

interface DeliveryAreaItem {
  id: string;
  version: number;
  area: {
    name: string;
    description?: string | null;
    effect: "allow" | "exclude";
    shape: AreaShape;
    feeCents: number;
    priority: number;
    active: boolean;
  };
}

type CoverageDecision =
  | {
      decision: "allowed";
      covered: true;
      areaId: string;
      areaName: string;
      ruleKind: string;
      ruleVersion: number;
      feeCents: number;
      priority: number;
    }
  | { decision: "excluded"; covered: false; exclusionId: string; ruleVersion: number }
  | { decision: "outside" | "invalid_point" | "unavailable" | "disabled"; covered: false };

const SVG_W = 340;
const SVG_H = 260;

function renderShapeSvg(
  shape: AreaShape,
  effect: "allow" | "exclude",
  vp: SvgViewport,
  key: string,
  highlight = false,
) {
  const stroke = effect === "exclude" ? "#dc2626" : "#16815e";
  const fill = effect === "exclude" ? "rgb(220 38 38 / 0.16)" : "rgb(22 129 94 / 0.16)";
  const strokeWidth = highlight ? 2.5 : 1.5;
  const dash = effect === "exclude" ? "5 3" : undefined;

  if (shape.kind === "radius") {
    const c = projectToSvg(shape.center.longitude, shape.center.latitude, vp);
    const r = Math.max(2, metersToSvgPixels(shape.radiusMeters, vp));
    return (
      <g key={key}>
        <circle cx={c.x} cy={c.y} r={r} fill={fill} stroke={stroke} strokeWidth={strokeWidth} strokeDasharray={dash} />
        <circle cx={c.x} cy={c.y} r={3.5} fill={stroke} />
      </g>
    );
  }
  if (shape.kind === "distance_band") {
    const c = projectToSvg(shape.center.longitude, shape.center.latitude, vp);
    const rMax = Math.max(4, metersToSvgPixels(shape.maxDistanceMeters, vp));
    const rMin = Math.max(0, metersToSvgPixels(shape.minDistanceMeters, vp));
    return (
      <g key={key}>
        <circle cx={c.x} cy={c.y} r={rMax} fill={fill} stroke={stroke} strokeWidth={strokeWidth} strokeDasharray={dash} />
        {rMin > 0 && (
          <circle cx={c.x} cy={c.y} r={rMin} fill="var(--paper)" fillOpacity={0.7} stroke={stroke} strokeWidth={1} strokeDasharray="3 3" />
        )}
        <circle cx={c.x} cy={c.y} r={3.5} fill={stroke} />
      </g>
    );
  }
  const polys = shape.kind === "polygon" ? [shape.geometry.coordinates] : shape.geometry.coordinates;
  return (
    <g key={key}>
      {polys.map((rings, pi) => {
        const pts = (rings[0] ?? [])
          .map(([lon, lat]) => {
            const p = projectToSvg(lon, lat, vp);
            return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
          })
          .join(" ");
        return (
          <polygon
            key={pi}
            points={pts}
            fill={fill}
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeDasharray={dash}
          />
        );
      })}
    </g>
  );
}

function InteractiveSvgMap({
  areas,
  draftShape,
  draftEffect,
  testPin,
  onTapPoint,
}: {
  areas: DeliveryAreaItem[];
  draftShape?: AreaShape;
  draftEffect?: "allow" | "exclude";
  testPin?: LonLat | null;
  onTapPoint?: (pt: LonLat) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const bounds = useMemo(() => {
    const shapes = areas.map((a) => a.area.shape);
    if (draftShape) shapes.push(draftShape);
    return computeGeoBounds(shapes, testPin ? [testPin] : [], DEFAULT_CENTER);
  }, [areas, draftShape, testPin]);

  const vp: SvgViewport = useMemo(
    () => ({ bounds, width: SVG_W, height: SVG_H, zoom, panX: pan.x, panY: pan.y }),
    [bounds, zoom, pan],
  );

  function toSvgCoords(clientX: number, clientY: number) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: SVG_W / 2, y: SVG_H / 2 };
    return {
      x: ((clientX - rect.left) / rect.width) * SVG_W,
      y: ((clientY - rect.top) / rect.height) * SVG_H,
    };
  }

  return (
    <div style={{ display: "grid", gap: "0.5rem" }}>
      <div className="area-svg-controls">
        <button type="button" onClick={() => setZoom((z) => Math.min(8, Number((z * 1.4).toFixed(2))))}>
          Zoom +
        </button>
        <button type="button" onClick={() => setZoom((z) => Math.max(0.4, Number((z / 1.4).toFixed(2))))}>
          Zoom -
        </button>
        <button
          type="button"
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}
        >
          Ajustar
        </button>
      </div>
      <div className="area-svg-wrap">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          className="area-svg-canvas"
          onPointerDown={(e) => {
            dragRef.current = { x: e.clientX, y: e.clientY, moved: false };
          }}
          onPointerMove={(e) => {
            if (!dragRef.current) return;
            const dx = e.clientX - dragRef.current.x;
            const dy = e.clientY - dragRef.current.y;
            if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragRef.current.moved = true;
            if (dragRef.current.moved) {
              dragRef.current.x = e.clientX;
              dragRef.current.y = e.clientY;
              setPan((p) => ({ x: p.x + dx, y: p.y + dy }));
            }
          }}
          onPointerUp={(e) => {
            const wasTap = dragRef.current && !dragRef.current.moved;
            dragRef.current = null;
            if (wasTap && onTapPoint) {
              const pt = toSvgCoords(e.clientX, e.clientY);
              onTapPoint(unprojectFromSvg(pt.x, pt.y, vp));
            }
          }}
          onPointerCancel={() => {
            dragRef.current = null;
          }}
        >
          {/* Subtle reference grid */}
          <line x1={0} y1={SVG_H / 2} x2={SVG_W} y2={SVG_H / 2} stroke="currentColor" strokeOpacity={0.08} />
          <line x1={SVG_W / 2} y1={0} x2={SVG_W / 2} y2={SVG_H} stroke="currentColor" strokeOpacity={0.08} />
          {areas.map((item) => renderShapeSvg(item.area.shape, item.area.effect, vp, item.id, false))}
          {draftShape && renderShapeSvg(draftShape, draftEffect ?? "allow", vp, "draft", true)}
          {testPin && (() => {
            const p = projectToSvg(testPin.longitude, testPin.latitude, vp);
            return (
              <g>
                <circle cx={p.x} cy={p.y} r={6} fill="#2563eb" stroke="#ffffff" strokeWidth={2} />
              </g>
            );
          })()}
        </svg>
      </div>
    </div>
  );
}

function emptyDraft(): AreaDraft {
  return {
    name: "",
    description: "",
    effect: "allow",
    kind: "radius",
    center: { ...DEFAULT_CENTER },
    radiusMeters: 2000,
    minDistanceMeters: 0,
    maxDistanceMeters: 3000,
    vertices: [
      [0, 0],
      [0.01, 0],
      [0.01, 0.01],
    ],
    feeCents: 600,
    priority: 10,
    active: true,
    exclusionConfirmed: false,
  };
}

function fromItem(item: DeliveryAreaItem): AreaDraft {
  const s = item.area.shape;
  return {
    name: item.area.name,
    description: item.area.description ?? "",
    effect: item.area.effect,
    kind: s.kind === "multipolygon" ? "polygon" : s.kind,
    center: "center" in s ? s.center : { ...DEFAULT_CENTER },
    radiusMeters: s.kind === "radius" ? s.radiusMeters : 2000,
    minDistanceMeters: s.kind === "distance_band" ? s.minDistanceMeters : 0,
    maxDistanceMeters: s.kind === "distance_band" ? s.maxDistanceMeters : 3000,
    vertices:
      s.kind === "polygon"
        ? (s.geometry.coordinates[0] ?? []).slice(0, -1)
        : s.kind === "multipolygon"
          ? (s.geometry.coordinates[0]?.[0] ?? []).slice(0, -1)
          : [],
    feeCents: item.area.feeCents,
    priority: item.area.priority,
    active: item.area.active,
    exclusionConfirmed: item.area.effect === "exclude" && item.area.active,
    preservedShape: s.kind === "multipolygon" || (s.kind === "polygon" && s.geometry.coordinates.length > 1) ? s : undefined,
  };
}

export function DeliveryAreasSettings() {
  const can = useCan();
  const online = useOnline();
  const canManage = can(Permissions.STORE_SETTINGS_MANAGE);

  const areasQuery = useResource<{ items: DeliveryAreaItem[]; total: number }>(
    "delivery-areas",
    "/delivery-areas?limit=100&offset=0",
    canManage,
  );
  const modeQuery = useResource<DeliveryCheckoutSetup>(
    "delivery-areas-mode",
    "/delivery-areas/mode",
    canManage,
  );

  const modeMutation = useApiMutation<{ method: "neighborhood" | "distance_map"; confirmed: true }, DeliveryCheckoutSetup>(
    "/delivery-areas/checkout-method",
    "PUT",
  );
  const createMutation = useApiMutation<{ area: Record<string, unknown>; key: string }, DeliveryAreaItem>(
    "/delivery-areas",
    "POST",
    { headers: (v) => ({ "Idempotency-Key": v.key }), payload: (v) => v.area },
  );
  const updateMutation = useApiMutation<
    { id: string; expectedVersion: number; area: Record<string, unknown> },
    DeliveryAreaItem
  >((b) => `/delivery-areas/${b.id}`, "PATCH", { payload: (b) => ({ expectedVersion: b.expectedVersion, area: b.area }) });
  const testPointMutation = useApiMutation<LonLat, DeliveryCoveragePreview>(
    "/delivery-areas/preview-point",
    "POST",
  );

  const [filterEffect, setFilterEffect] = useState<"all" | "allow" | "exclude">("all");
  const [testPin, setTestPin] = useState<LonLat>(DEFAULT_CENTER);
  const [testResult, setTestResult] = useState<CoverageDecision | null>(null);
  const [testError, setTestError] = useState("");
  const [testDistance,setTestDistance]=useState<number|null>(null);
  const [testAddress, setTestAddress] = useState({zipCode:"",street:"",number:"",neighborhood:"",city:"",state:""});
  const addressPreview = useApiMutation<Record<string, string>, DeliveryCoveragePreview>("/delivery-areas/preview-address", "POST");
  async function runAddressPreview() {
    setTestError(""); setTestResult(null);
    try {
      const {state,...address}=testAddress;
      const preview=await addressPreview.mutateAsync({...address,...(state.trim()?{state}:{})});
      setTestResult(preview.coverage); setTestDistance(preview.distanceFromAreaCenterMeters);
    } catch (err) { setTestError(err instanceof Error ? err.message : "Não foi possível testar endereço."); }
  }
  const [modeError, setModeError] = useState("");

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<{ id: string; version: number } | null>(null);
  const [draft, setDraft] = useState<AreaDraft>(emptyDraft);
  const [formError, setFormError] = useState("");
  const [locationConfirmed, setLocationConfirmed] = useState(false);
  const createIntent = useRef<{ fingerprint: string; key: string } | null>(null);

  const draftPreviewShape: AreaShape | undefined = useMemo(() => {
    if (!sheetOpen) return undefined;
    if (draft.preservedShape) return draft.preservedShape;
    if (draft.kind === "radius") {
      return { kind: "radius", center: draft.center, radiusMeters: draft.radiusMeters };
    }
    if (draft.kind === "distance_band") {
      return {
        kind: "distance_band",
        center: draft.center,
        minDistanceMeters: draft.minDistanceMeters,
        maxDistanceMeters: draft.maxDistanceMeters,
      };
    }
    if (draft.vertices.length >= 2) {
      return {
        kind: "polygon",
        geometry: {
          type: "Polygon",
          coordinates: [[...draft.vertices, draft.vertices[0]!]],
        },
      };
    }
    return undefined;
  }, [sheetOpen, draft]);

  if (!canManage) return <NoPermission title="Áreas de entrega geográficas" />;

  const allItems = areasQuery.data?.items ?? [];
  const filteredItems = allItems.filter((a) =>
    filterEffect === "all" ? true : a.area.effect === filterEffect,
  );
  const setup = modeQuery.data;

  async function switchMode(method: "neighborhood" | "distance_map") {
    if (!window.confirm("Usar esta forma de cobrança nas próximas entregas?")) return;
    setModeError("");
    try {
      await modeMutation.mutateAsync({method, confirmed: true});
      await modeQuery.refetch();
    } catch (err) {
      setModeError(err instanceof Error ? err.message : "Erro ao alterar modo.");
    }
  }

  async function runTestPoint() {
    setTestError("");
    setTestResult(null);
    try {
      const res = await testPointMutation.mutateAsync(testPin);
      setTestResult(res.coverage); setTestDistance(res.distanceFromAreaCenterMeters);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : "Erro ao testar ponto.");
    }
  }

  function openNew() {
    createIntent.current = null;
    setLocationConfirmed(false);
    setEditing(null);
    setDraft(emptyDraft());
    setFormError("");
    setSheetOpen(true);
  }

  function openEdit(item: DeliveryAreaItem) {
    setEditing({ id: item.id, version: item.version });
    setDraft(fromItem(item));
    setFormError("");
    setSheetOpen(true);
  }

  async function saveArea(e: React.FormEvent) {
    e.preventDefault();
    setFormError("");
    if (!editing && !locationConfirmed) return setFormError("Confirme as coordenadas da unidade antes de salvar.");
    const built = buildDeliveryAreaPayload(draft);
    if (!built.ok) return setFormError(built.error);

    try {
      if (editing) {
        await updateMutation.mutateAsync({
          id: editing.id,
          expectedVersion: editing.version,
          area: built.payload,
        });
      } else {
        createIntent.current = areaCreateIntent(createIntent.current, built.payload, randomId);
        await createMutation.mutateAsync({ area: built.payload, key: createIntent.current.key });
      }
      setSheetOpen(false);
      await areasQuery.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Erro ao salvar área.");
    }
  }

  return (
    <div className="settings-page">
      <SettingsHeader
        title="Áreas de entrega geográficas"
        subtitle="Raios, faixas de distância, polígonos e exclusões"
      />
      <OfflineBanner />

      <Section title="Como você cobra a entrega?">
        <DataState query={modeQuery}>
          <Message>{setup?.method && setup.deliveryEnabled ? 'Entrega configurada: ' + (setup.method === 'distance_map' ? 'por distância ou mapa' : 'por bairros ou regiões') : 'Configuração de entrega pendente.'}</Message>
          <div className="chip-row">
            <button type="button" aria-pressed={setup?.method === 'distance_map'}
              disabled={!online || modeMutation.isPending || setup?.method === 'distance_map' || !setup?.hasActiveDeliveryAreas || setup.hasActiveLegacyZones}
              onClick={() => void switchMode('distance_map')}>Usar distância ou mapa</button>
            <button type="button" aria-pressed={setup?.method === 'neighborhood'}
              disabled={!online || modeMutation.isPending || setup?.method === 'neighborhood' || !setup?.hasActiveLegacyZones}
              onClick={() => void switchMode('neighborhood')}>Usar bairros ou regiões</button>
          </div>
          {setup?.hasActiveLegacyZones && <Message>Bairros ativos têm prioridade. Desative-os antes de escolher distância ou mapa.</Message>}
          <Link to="../orders">Configurar bairros e modalidade de entrega</Link>
          {modeError && <Message error>{modeError}</Message>}
        </DataState>
        {distanceBandWarnings(allItems.map(item=>item.area)).map((w,i)=><Message key={i}>{w.kind === 'gap' ? 'Possível lacuna entre faixas' : 'Faixas sobrepostas'} de {w.from/1000} a {w.to/1000} km (mesmo centro, áreas desta lista). Teste um ponto no mapa.</Message>)}
      </Section>

      <Section
        title="Mapa interativo e teste de ponto"
        hint="Toque no mapa para posicionar o pino de teste; arraste para mover."
      >
        <div className="two-col">
          {([["zipCode","CEP"],["street","Rua"],["number","Número"],["neighborhood","Bairro"],["city","Cidade"],["state","UF"]] as const).map(([key,label])=>
            <Field key={key} label={label}><input value={testAddress[key]} onChange={e=>{setTestAddress({...testAddress,[key]:e.target.value});setTestResult(null);}} /></Field>
          )}
        </div>
        {testResult?.decision === "allowed" && testDistance !== null && <Message>{(testDistance/1000).toFixed(2).replace(".",",")} km do centro da área (em linha reta, aprox.)</Message>}
        <button type="button" disabled={!online || addressPreview.isPending || !testAddress.zipCode || !testAddress.street || !testAddress.number || !testAddress.neighborhood || !testAddress.city} onClick={()=>void runAddressPreview()}>Testar endereço</button>
        <InteractiveSvgMap
          areas={allItems}
          testPin={testPin}
          onTapPoint={(pt) => setTestPin(pt)}
        />
        <div className="two-col">
          <Field label="Latitude">
            <input
              type="number"
              step="0.000001"
              value={testPin.latitude}
              onChange={(e) =>
                setTestPin((p) => ({ ...p, latitude: Number(e.target.value) || 0 }))
              }
            />
          </Field>
          <Field label="Longitude">
            <input
              type="number"
              step="0.000001"
              value={testPin.longitude}
              onChange={(e) =>
                setTestPin((p) => ({ ...p, longitude: Number(e.target.value) || 0 }))
              }
            />
          </Field>
        </div>
        <button
          type="button"
          className="ghost-btn"
          disabled={!online || testPointMutation.isPending}
          onClick={runTestPoint}
        >
          {testPointMutation.isPending ? "Testando..." : "Testar cobertura deste ponto"}
        </button>
        {testError && <Message error>{testError}</Message>}
        {testResult && (
          <Message error={testResult.decision === "excluded" || testResult.decision === "outside"}>
            {testResult.decision === "allowed"
              ? `Coberto por "${testResult.areaName}" · Taxa: ${money(testResult.feeCents)} · Prioridade ${testResult.priority}`
              : testResult.decision === "excluded"
                ? "Ponto bloqueado por área de exclusão."
                : `Resultado: ${testResult.decision} (fora de cobertura).`}
          </Message>
        )}
      </Section>

      <Section title="Regras cadastradas">
        <div className="chip-row">
          {(["all", "allow", "exclude"] as const).map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filterEffect === f}
              onClick={() => setFilterEffect(f)}
            >
              {f === "all" ? "Todas" : f === "allow" ? "Permitidas" : "Exclusões"}
            </button>
          ))}
        </div>
        <DataState
          query={areasQuery}
          empty={filteredItems.length === 0}
          emptyText="Nenhuma área cadastrada neste filtro."
        >
          <div className="settings-menu-grid">
            {filteredItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className="list-card"
                style={{ width: "100%", textAlign: "left" }}
                onClick={() => openEdit(item)}
              >
                <div>
                  <strong>{item.area.name}</strong>
                  <p style={{ color: "var(--muted)", fontSize: "0.84rem" }}>
                    {item.area.effect === "exclude"
                      ? "Exclusão (bloqueio)"
                      : `Taxa ${money(item.area.feeCents)}`}{" "}
                    · {item.area.shape.kind} · P{item.area.priority} · v{item.version}
                  </p>
                </div>
                <span className={`badge ${item.area.active ? "ok" : "off"}`}>
                  {item.area.active ? "Ativa" : "Inativa"}
                </span>
              </button>
            ))}
          </div>
        </DataState>
        <button type="button" className="primary-btn" disabled={!online} onClick={openNew}>
          + Nova área geográfica
        </button>
      </Section>

      <Sheet
        open={sheetOpen}
        title={editing ? `Editar área (v${editing.version})` : "Nova área geográfica"}
        onClose={() => setSheetOpen(false)}
      >
        <form onSubmit={saveArea} className="settings-menu-grid">
          <Field label="Nome da área">
            <input
              value={draft.name}
              maxLength={100}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              required
            />
          </Field>
          <Field label="Descrição (opcional)">
            <input value={draft.description} maxLength={500} onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))} />
          </Field>
          <div className="two-col">
            <Field label="Efeito">
              <select
                value={draft.effect}
                onChange={(e) => {
                  const eff = e.target.value as "allow" | "exclude";
                  setDraft((d) => ({
                    ...d,
                    effect: eff,
                    feeCents: eff === "exclude" ? 0 : d.feeCents,
                  }));
                }}
              >
                <option value="allow">Permitir entrega</option>
                <option value="exclude">Excluir / bloquear</option>
              </select>
            </Field>
            <Field label="Geometria">
              <select
                value={draft.kind}
                disabled={Boolean(draft.preservedShape)}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    kind: e.target.value as AreaDraft["kind"],
                  }))
                }
              >
                <option value="radius">Centro e raio</option>
                <option value="distance_band">Faixa de distância</option>
                <option value="polygon">Polígono</option>
              </select>
            </Field>
          </div>

          {draft.preservedShape ? <Message>Geometria complexa preservada integralmente. A edição geométrica não está disponível neste aplicativo.</Message> : <>
          <InteractiveSvgMap
            areas={allItems.filter((a) => a.id !== editing?.id)}
            draftShape={draftPreviewShape}
            draftEffect={draft.effect}
            onTapPoint={(pt) => {
              if (draft.kind === "polygon") {
                setDraft((d) => ({
                  ...d,
                  vertices: [...d.vertices, [pt.longitude, pt.latitude]],
                }));
              } else {
                setDraft((d) => ({ ...d, center: pt }));
              }
            }}
          />
          <small style={{ color: "var(--muted)" }}>
            {draft.kind === "polygon"
              ? "Toque no mapa para adicionar vértices ao polígono."
              : "Toque no mapa para reposicionar o centro."}
          </small>

          {draft.kind !== "polygon" ? (
            <>
              <div className="two-col">
                <Field label="Latitude do centro">
                  <input
                    type="number"
                    step="0.000001"
                    value={draft.center.latitude}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        center: { ...d.center, latitude: Number(e.target.value) || 0 },
                      }))
                    }
                  />
                </Field>
                <Field label="Longitude do centro">
                  <input
                    type="number"
                    step="0.000001"
                    value={draft.center.longitude}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        center: { ...d.center, longitude: Number(e.target.value) || 0 },
                      }))
                    }
                  />
                </Field>
              </div>
              {draft.kind === "radius" ? (
                <Field label="Raio (metros)">
                  <input
                    type="number"
                    min={1}
                    max={100000}
                    value={draft.radiusMeters}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, radiusMeters: Math.round(Number(e.target.value) || 0) }))
                    }
                  />
                </Field>
              ) : (
                <div className="two-col">
                  <Field label="Distância mínima (m)">
                    <input
                      type="number"
                      min={0}
                      max={100000}
                      value={draft.minDistanceMeters}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          minDistanceMeters: Math.round(Number(e.target.value) || 0),
                        }))
                      }
                    />
                  </Field>
                  <Field label="Distância máxima (m)">
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      value={draft.maxDistanceMeters}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          maxDistanceMeters: Math.round(Number(e.target.value) || 0),
                        }))
                      }
                    />
                  </Field>
                </div>
              )}
            </>
          ) : (
            <div style={{ display: "grid", gap: "0.45rem" }}>
              <strong>Vértices (Lon / Lat)</strong>
              {draft.vertices.map((v, idx) => (
                <div key={idx} className="coord-row">
                  <input
                    type="number"
                    step="0.000001"
                    aria-label={`Longitude vértice ${idx + 1}`}
                    value={v[0]}
                    onChange={(e) => {
                      const val = Number(e.target.value) || 0;
                      setDraft((d) => ({
                        ...d,
                        vertices: d.vertices.map((pt, i) =>
                          i === idx ? ([val, pt[1]] as Position) : pt,
                        ),
                      }));
                    }}
                  />
                  <input
                    type="number"
                    step="0.000001"
                    aria-label={`Latitude vértice ${idx + 1}`}
                    value={v[1]}
                    onChange={(e) => {
                      const val = Number(e.target.value) || 0;
                      setDraft((d) => ({
                        ...d,
                        vertices: d.vertices.map((pt, i) =>
                          i === idx ? ([pt[0], val] as Position) : pt,
                        ),
                      }));
                    }}
                  />
                  <button
                    type="button"
                    className="ghost-btn"
                    style={{ minHeight: 44, padding: "0 0.7rem" }}
                    onClick={() =>
                      setDraft((d) => ({
                        ...d,
                        vertices: d.vertices.filter((_, i) => i !== idx),
                      }))
                    }
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          </>}

          {!editing && <label className="check-row"><input type="checkbox" checked={locationConfirmed} onChange={(e) => setLocationConfirmed(e.target.checked)} /><span>Configurei e conferi as coordenadas desta área; a localização da unidade não está disponível automaticamente.</span></label>}

          {draft.effect === "allow" && (
            <CentsInput
              label="Taxa de entrega (R$)"
              value={draft.feeCents}
              onChange={(feeCents) => setDraft((d) => ({ ...d, feeCents }))}
            />
          )}

          <Field label="Prioridade (-10000 a 10000)" hint="Maior valor vence em sobreposições">
            <input
              type="number"
              min={-10000}
              max={10000}
              value={draft.priority}
              onChange={(e) =>
                setDraft((d) => ({ ...d, priority: Math.round(Number(e.target.value) || 0) }))
              }
            />
          </Field>

          <label className="check-row">
            <input
              type="checkbox"
              checked={draft.active}
              onChange={(e) => setDraft((d) => ({ ...d, active: e.target.checked }))}
            />
            <span>Área ativa</span>
          </label>

          {draft.effect === "exclude" && draft.active && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={draft.exclusionConfirmed}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, exclusionConfirmed: e.target.checked }))
                }
              />
              <span>Confirmo o bloqueio de entregas nesta região</span>
            </label>
          )}

          {formError && <Message error>{formError}</Message>}

          <button
            type="submit"
            className="primary-btn"
            disabled={!online || createMutation.isPending || updateMutation.isPending}
          >
            {createMutation.isPending || updateMutation.isPending
              ? "Salvando..."
              : editing
                ? "Salvar alterações"
                : "Criar área"}
          </button>
        </form>
      </Sheet>
    </div>
  );
}
