import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import {
  Badge, Button, Card, Checkbox, Field, Modal, Select, Spinner, TextArea, TextInput, Toggle, useToast,
} from "../components/ui";
import MediaPicker from "./MediaPicker";
import { liveCheck, SITE_URL, ctaUrlError, moveItem } from "./contentTools";
import { homeSettingsSchemas } from "../../shared/homeSchemas.js";

/**
 * Homepage manager (spec §9). Square admin design is unchanged; only the
 * storefront uses Design System v2. Every section saves through the shared
 * zod schemas and runs a live check against `/api/home`.
 */

const SECTIONS = [
  ["placeholder", "Product placeholder"],
  ["announcement", "Announcement bar"],
  ["navigation", "Navigation"],
  ["hero", "Hero slides"],
  ["new-arrivals", "New Arrivals"],
  ["promo", "Promo banner"],
  ["collections", "Featured Collections"],
  ["newsletter", "Newsletter"],
  ["footer", "Footer"],
  ["brand", "Brand"],
  ["listing", "Listing pages"],
];

const SETTING_FOR = {
  placeholder: "product_placeholder",
  announcement: "announcement",
  navigation: "nav",
  "new-arrivals": "home_sections",
  promo: "promo_banner",
  newsletter: "newsletter",
  footer: "footer",
  brand: "brand",
  listing: "listing_pages",
};

const LIVE_CHECK = {
  product_placeholder: (d, v) => Boolean(d?.productPlaceholder?.mediaId) === Boolean(v.mediaId),
  announcement: (d, v) => d?.announcement?.text === v.text,
  nav: (d, v) => d?.nav?.length === v.length,
  home_sections: (d, v) => d?.newArrivals?.title === v.newArrivals?.title,
  promo_banner: (d, v) => d?.promoBanner?.bigText === v.bigText,
  newsletter: (d, v) => d?.newsletter?.title === v.title,
  footer: (d, v) => d?.footer?.blurb === v.blurb,
  brand: (d, v) => d?.brand?.name === v.name,
  listing_pages: (d, v) => d?.listingPages?.new?.title === v.new?.title,
};

function SectionShell({ id, title, summary, live = true, children }) {
  return (
    <section id={id} className="scroll-mt-6">
      <Card className="p-5">
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
          <div>
            <h2 className="font-display text-[18px] font-extrabold uppercase tracking-tight">{title}</h2>
            <p className="mt-1 text-[13px] text-graphite">{summary}</p>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone={live ? "ok" : "stone"}>{live ? "LIVE" : "HIDDEN"}</Badge>
            <a
              href={`${SITE_URL}/?debug=1#${id}`}
              target="_blank"
              rel="noopener noreferrer"
              className="label border border-line px-2 py-1 text-graphite hover:border-ink hover:text-ink"
            >
              VIEW ON SITE ↗
            </a>
          </div>
        </div>
        {children}
      </Card>
    </section>
  );
}

/** Generic settings editor: shared schema validation + live-check toast. */
function SettingForm({ id, title, summary, initial, live, render }) {
  const toast = useToast();
  const [draft, setDraft] = useState(null);
  const [errors, setErrors] = useState({});
  const query = useQuery({
    queryKey: ["admin", "home-setting", SETTING_FOR[id]],
    queryFn: () => api(`/admin/content/settings/${SETTING_FOR[id]}`).then((r) => r.data),
  });
  const value = draft ?? query.data ?? initial;
  const mutation = useMutation({
    mutationFn: (payload) => api(`/admin/content/settings/${SETTING_FOR[id]}`, {
      method: "PUT", body: payload,
    }),
    onSuccess: async (_, payload) => {
      const check = await liveCheck("/home", (d) => (LIVE_CHECK[SETTING_FOR[id]] ?? (() => true))(d, payload));
      toast.push(check.ok ? "LIVE ON SITE ✓" : `SAVED — NOT VISIBLE ON SITE (${check.reason})`, check.ok ? "ok" : "danger");
      setDraft(null);
      query.refetch();
    },
    onError: (err) => toast.push(err?.message || "Save failed", "danger"),
  });

  const save = () => {
    const parsed = homeSettingsSchemas[SETTING_FOR[id]].safeParse(value);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join(".") || "_", i.message])));
      toast.push("Please fix the highlighted fields", "danger");
      return;
    }
    setErrors({});
    mutation.mutate(parsed.data);
  };

  if (query.isLoading) return <SectionShell id={id} title={title} summary={summary}><Spinner /></SectionShell>;

  return (
    <SectionShell id={id} title={title} summary={summary} live={live}>
      <div className="space-y-4">
        {render(value, (patch) => setDraft({ ...value, ...patch }), errors)}
        <div className="flex justify-end border-t border-line pt-4">
          <Button onClick={save} disabled={mutation.isPending}>
            {mutation.isPending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </div>
    </SectionShell>
  );
}

function MediaField({ label, value, onChange, hint }) {
  const [open, setOpen] = useState(false);
  const id = value?.key ?? value?.mediaId ?? null;
  return (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-3">
        <div className="flex h-16 w-20 items-center justify-center border border-line bg-card text-[11px] text-stone">
          {value?.url ? <img src={value.url} alt="" className="h-full w-full object-cover" /> : "No image"}
        </div>
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>Choose image</Button>
        {id && <Button variant="ghost" size="sm" onClick={() => onChange(null)}>Clear</Button>}
      </div>
      <MediaPicker
        open={open}
        onClose={() => setOpen(false)}
        onSelect={(ids, items) => {
          const item = items?.[0];
          onChange(item ? { key: item.id, mediaId: item.id, url: item.url, alt: item.alt, width: item.width, height: item.height } : null);
        }}
      />
    </Field>
  );
}

/* ---------------------------------------------------------------- Hero */

function HeroEditor() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["admin", "content"],
    queryFn: () => api("/admin/content").then((r) => r.data),
  });
  const [editing, setEditing] = useState(null);
  const slides = query.data?.heroSlides ?? [];

  const save = useMutation({
    mutationFn: ({ id, payload }) => api(id ? `/admin/content/hero/${id}` : "/admin/content/hero", {
      method: id ? "PUT" : "POST", body: payload,
    }),
    onSuccess: async () => {
      const check = await liveCheck("/home", (d) => Boolean(d?.hero?.length));
      toast.push(check.ok ? "LIVE ON SITE ✓" : `SAVED — NOT VISIBLE (${check.reason})`, check.ok ? "ok" : "danger");
      setEditing(null);
      queryClient.invalidateQueries({ queryKey: ["admin", "content"] });
    },
  });

  const toggle = useMutation({
    mutationFn: (slide) => api(`/admin/content/hero/${slide.id}`, {
      method: "PUT", body: { ...slide, active: !slide.active },
    }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin", "content"] }),
  });
  const remove = useMutation({
    mutationFn: (slide) => api(`/admin/content/hero/${slide.id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin", "content"] }),
  });
  const reorder = useMutation({
    mutationFn: (ids) => api("/admin/content/hero/reorder", { method: "PUT", body: { ids } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin", "content"] }),
  });

  if (query.isLoading) return <SectionShell id="hero" title="Hero slides" summary="1–5 slides"><Spinner /></SectionShell>;

  return (
    <SectionShell id="hero" title="Hero slides" summary="Up to five autoplaying slides. Drag-free reorder with the arrow buttons." live={slides.length > 0}>
      <div className="space-y-4">
        {slides.map((slide, index) => (
          <Card key={slide.id} className="flex flex-wrap items-center gap-4 p-4">
            <div className="flex flex-col gap-1">
              <button className="label text-graphite hover:text-ink" onClick={() => reorder.mutate(moveItem(slides, index, index - 1).map((s) => s.id))} disabled={index === 0}>↑</button>
              <button className="label text-graphite hover:text-ink" onClick={() => reorder.mutate(moveItem(slides, index, index + 1).map((s) => s.id))} disabled={index === slides.length - 1}>↓</button>
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[14px] font-semibold">{slide.title}</p>
              <p className="label mt-1 text-stone">{slide.active ? "ACTIVE" : "HIDDEN"} · overlay {slide.overlayPct ?? 40}% · {slide.textTheme ?? "light"} text</p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => toggle.mutate(slide)}>{slide.active ? "Hide" : "Show"}</Button>
            <Button variant="outline" size="sm" onClick={() => setEditing(slide)}>Edit</Button>
            <Button variant="danger" size="sm" onClick={() => remove.mutate(slide)} disabled={slides.length <= 1}>Delete</Button>
          </Card>
        ))}
        {slides.length === 0 && <p className="text-[13px] text-graphite">No slides yet. Add the first one.</p>}
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="outline" onClick={() => setEditing({ title: "", active: true, overlayPct: 40, textTheme: "light" })} disabled={slides.length >= 5}>
            Add slide
          </Button>
        </div>
      </div>

      {editing && (
        <HeroFields
          slide={editing}
          onClose={() => setEditing(null)}
          onSave={(payload) => save.mutate({ id: editing.id, payload })}
          saving={save.isPending}
        />
      )}
    </SectionShell>
  );
}

function HeroFields({ slide, onClose, onSave, saving }) {
  const [form, setForm] = useState(slide);
  const set = (patch) => setForm((prev) => ({ ...prev, ...patch }));
  const err = ctaUrlError(form.ctaUrl);
  return (
    <Modal open onClose={onClose} title={slide.id ? "Edit hero slide" : "New hero slide"} wide>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Title" error={!form.title ? "Required" : undefined}>
          <TextInput value={form.title ?? ""} onChange={(e) => set({ title: e.target.value })} maxLength={80} />
        </Field>
        <Field label="Eyebrow">
          <TextInput value={form.eyebrow ?? ""} onChange={(e) => set({ eyebrow: e.target.value })} maxLength={80} />
        </Field>
        <Field label="Paragraph" className="sm:col-span-2">
          <TextArea rows={3} value={form.subtitle ?? ""} onChange={(e) => set({ subtitle: e.target.value })} maxLength={220} />
        </Field>
        <Field label="CTA label"><TextInput value={form.ctaLabel ?? ""} onChange={(e) => set({ ctaLabel: e.target.value })} /></Field>
        <Field label="CTA URL" error={err}><TextInput value={form.ctaUrl ?? ""} onChange={(e) => set({ ctaUrl: e.target.value })} placeholder="/shop" /></Field>
        <MediaField label="Desktop image" value={form.image} onChange={(image) => set({ mediaId: image?.mediaId ?? null, image })} />
        <MediaField label="Mobile image (optional)" value={form.mobileImage} onChange={(image) => set({ mobileMediaId: image?.mediaId ?? null, mobileImage: image })} />
        <Field label={`Overlay: ${form.overlayPct ?? 40}%`}>
          <input type="range" min="0" max="80" value={form.overlayPct ?? 40} onChange={(e) => set({ overlayPct: Number(e.target.value) })} className="w-full accent-ink" />
        </Field>
        <Field label="Text theme">
          <Select value={form.textTheme ?? "light"} onChange={(e) => set({ textTheme: e.target.value })}>
            <option value="light">Light (white text)</option>
            <option value="dark">Dark (black text)</option>
          </Select>
        </Field>
        <div className="sm:col-span-2"><Checkbox label="Active" checked={form.active !== false} onChange={(e) => set({ active: e.target.checked })} /></div>
      </div>
      <div className="mt-6 flex justify-end gap-2 border-t border-line pt-4">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={() => onSave(form)} disabled={saving || !form.title || Boolean(err)}>{saving ? "Saving…" : "Save slide"}</Button>
      </div>
    </Modal>
  );
}

/* ---------------------------------------------------------- Collections */

function CollectionsEditor() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["admin", "collections"],
    queryFn: () => api("/admin/content/collections").then((r) => r.data?.collections ?? []),
  });
  const categories = useQuery({
    queryKey: ["admin", "categories-list"],
    queryFn: () => api("/admin/categories?limit=60").then((r) => r.data ?? []),
  });
  const tiles = query.data ?? [];
  const save = useMutation({
    mutationFn: (tile) => api(tile.id ? `/admin/content/collections/${tile.id}` : "/admin/content/collections", {
      method: tile.id ? "PUT" : "POST", body: tile,
    }),
    onSuccess: async () => {
      const check = await liveCheck("/home", (d) => Boolean(d?.collections?.tiles?.length));
      toast.push(check.ok ? "LIVE ON SITE ✓" : `SAVED — NOT VISIBLE (${check.reason})`, check.ok ? "ok" : "danger");
      queryClient.invalidateQueries({ queryKey: ["admin", "collections"] });
    },
  });
  const remove = useMutation({
    mutationFn: (tile) => api(`/admin/content/collections/${tile.id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin", "collections"] }),
  });
  const reorder = useMutation({
    mutationFn: (ids) => api("/admin/content/collections/reorder", { method: "PUT", body: { ids } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin", "collections"] }),
  });
  const [editing, setEditing] = useState(null);

  return (
    <SectionShell id="collections" title="Featured Collections" summary="Six active tiles render the bento; other counts use a uniform grid." live={tiles.filter((t) => t.active).length === 6}>
      {tiles.filter((t) => t.active).length !== 6 && (
        <p className="mb-4 border border-warn px-3 py-2 text-[13px] text-warn">Fewer or more than six active tiles — the uniform grid will be used.</p>
      )}
      <div className="space-y-3">
        {tiles.map((tile, index) => (
          <Card key={tile.id} className="flex flex-wrap items-center gap-3 p-3">
            <span className="label w-6 text-stone">{String(index + 1).padStart(2, "0")}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[14px] font-semibold">{tile.label}</p>
              <p className="label text-stone">{tile.active ? "ACTIVE" : "HIDDEN"} · {tile.categorySlug ?? tile.linkUrl ?? "/shop"}</p>
            </div>
            <Button variant="ghost" size="sm" disabled={index === 0} onClick={() => reorder.mutate(moveItem(tiles, index, index - 1).map((t) => t.id))}>↑</Button>
            <Button variant="ghost" size="sm" disabled={index === tiles.length - 1} onClick={() => reorder.mutate(moveItem(tiles, index, index + 1).map((t) => t.id))}>↓</Button>
            <Button variant="outline" size="sm" onClick={() => setEditing(tile)}>Edit</Button>
            <Button variant="danger" size="sm" onClick={() => remove.mutate(tile)}>Delete</Button>
          </Card>
        ))}
        <div className="flex justify-end border-t border-line pt-4">
          <Button variant="outline" onClick={() => setEditing({ label: "", buttonLabel: "Shop Now", active: true })} disabled={tiles.length >= 12}>Add tile</Button>
        </div>
      </div>
      {editing && (
        <Modal open onClose={() => setEditing(null)} title={editing.id ? "Edit collection tile" : "New collection tile"} wide>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Label"><TextInput value={editing.label ?? ""} onChange={(e) => setEditing({ ...editing, label: e.target.value })} /></Field>
            <Field label="Button label"><TextInput value={editing.buttonLabel ?? "Shop Now"} onChange={(e) => setEditing({ ...editing, buttonLabel: e.target.value })} /></Field>
            <Field label="Category" hint="Leave empty and set a custom URL instead">
              <Select value={editing.categoryId ?? ""} onChange={(e) => setEditing({ ...editing, categoryId: e.target.value ? Number(e.target.value) : null })}>
                <option value="">— Custom URL —</option>
                {(categories.data ?? []).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
              </Select>
            </Field>
            <Field label="Custom URL" error={ctaUrlError(editing.linkUrl)}>
              <TextInput value={editing.linkUrl ?? ""} onChange={(e) => setEditing({ ...editing, linkUrl: e.target.value })} placeholder="/shop?category=…" />
            </Field>
            <MediaField label="Image" value={editing.image} onChange={(image) => setEditing({ ...editing, mediaId: image?.mediaId ?? null, image })} />
            <div className="self-end"><Checkbox label="Active" checked={editing.active !== false} onChange={(e) => setEditing({ ...editing, active: e.target.checked })} /></div>
          </div>
          <div className="mt-6 flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button disabled={!editing.label || Boolean(ctaUrlError(editing.linkUrl))} onClick={() => {
              save.mutate({ ...editing, categoryId: editing.categoryId || null });
              setEditing(null);
            }}>Save tile</Button>
          </div>
        </Modal>
      )}
    </SectionShell>
  );
}

/* ------------------------------------------------------------------ Page */

export default function HomepageAdmin() {
  return (
    <div>
      <div className="mb-6">
        <h1 className="font-display text-[26px] font-extrabold uppercase tracking-tight">Homepage</h1>
        <p className="mt-1 text-[14px] text-graphite">Edit every section of the storefront homepage. Saves go live immediately.</p>
      </div>

      <nav aria-label="Homepage sections" className="mb-6 flex gap-2 overflow-x-auto border-b border-line pb-3">
        {SECTIONS.map(([id, label]) => (
          <a key={id} href={`#${id}`} className="label shrink-0 border border-line px-3 py-2 text-graphite hover:border-ink hover:text-ink">{label}</a>
        ))}
      </nav>

      <div className="space-y-6">
        <SettingForm id="placeholder" title="Product placeholder" summary="Image shown wherever a product or collection has no image uploaded." live
          initial={{ mediaId: null, image: null, alt: "" }}
          render={(v, set) => (
            <div className="grid gap-4 sm:grid-cols-2">
              <MediaField
                label="Placement image"
                hint="Used on product cards with no image, and as the fallback for other slots."
                value={v.image}
                onChange={(image) => set({ mediaId: image?.mediaId ?? null, image, alt: image?.alt ?? "" })}
              />
              <Field label="Alt text"><TextInput value={v.alt ?? ""} onChange={(e) => set({ alt: e.target.value })} maxLength={200} /></Field>
            </div>
          )}
        />

        <SettingForm id="announcement" title="Announcement bar" summary="Black bar above the header." live
          initial={{ active: true, text: "", badge: "", linkLabel: "", linkUrl: "" }}
          render={(v, set, errors) => (
            <>
              <Toggle checked={v.active !== false} onChange={(active) => set({ active })} label="Active" />
              <Field label="Text" error={errors.text}>
                <TextInput value={v.text ?? ""} maxLength={120} onChange={(e) => set({ text: e.target.value })} />
              </Field>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Badge"><TextInput value={v.badge ?? ""} maxLength={12} onChange={(e) => set({ badge: e.target.value })} /></Field>
                <Field label="Link label"><TextInput value={v.linkLabel ?? ""} onChange={(e) => set({ linkLabel: e.target.value })} /></Field>
                <Field label="Link URL" error={ctaUrlError(v.linkUrl)}><TextInput value={v.linkUrl ?? ""} onChange={(e) => set({ linkUrl: e.target.value })} placeholder="/new" /></Field>
              </div>
            </>
          )}
        />

        <SettingForm id="navigation" title="Navigation" summary="Categories (fixed) plus up to five links. Removed pages are rejected." live
          initial={[]}
          render={(v, set, errors) => (
            <div className="space-y-3">
              {(Array.isArray(v) ? v : []).map((item, index) => (
                <Card key={index} className="grid gap-3 p-3 sm:grid-cols-4">
                  <Field label="Label"><TextInput value={item.label ?? ""} onChange={(e) => { const next = [...v]; next[index] = { ...item, label: e.target.value }; set(next); }} /></Field>
                  <Field label="URL"><TextInput value={item.url ?? ""} onChange={(e) => { const next = [...v]; next[index] = { ...item, url: e.target.value }; set(next); }} disabled={item.type === "categories"} /></Field>
                  <div className="self-end"><Checkbox label="Active" checked={item.active !== false} onChange={(e) => { const next = [...v]; next[index] = { ...item, active: e.target.checked }; set(next); }} /></div>
                  <div className="flex items-end gap-2">
                    <Button variant="ghost" size="sm" disabled={item.type === "categories" || index === 0} onClick={() => set(moveItem(v, index, index - 1))}>↑</Button>
                    <Button variant="ghost" size="sm" disabled={item.type === "categories" || index === v.length - 1} onClick={() => set(moveItem(v, index, index + 1))}>↓</Button>
                    <Button variant="danger" size="sm" disabled={item.type === "categories"} onClick={() => set(v.filter((_, i) => i !== index))}>Delete</Button>
                  </div>
                </Card>
              ))}
              {errors._ && <p className="text-[13px] text-danger">{errors._}</p>}
              <div className="flex justify-end">
                <Button variant="outline" size="sm" disabled={(v?.length ?? 0) >= 6} onClick={() => set([...(v ?? []), { id: `link-${Date.now()}`, type: "link", label: "New link", url: "/shop", active: true }])}>Add link</Button>
              </div>
            </div>
          )}
        />

        <HeroEditor />

        <SettingForm id="new-arrivals" title="New Arrivals" summary="Products come from the New flag, ordered by New order, topped up with newest products." live
          initial={{ newArrivals: { title: "New Arrivals", subtitle: "", limit: 8, ctaLabel: "See All", ctaUrl: "/new" }, collections: { title: "Featured Collections", subtitle: "" } }}
          render={(v, set, errors) => (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Title"><TextInput value={v.newArrivals?.title ?? ""} onChange={(e) => set({ ...v, newArrivals: { ...v.newArrivals, title: e.target.value } })} /></Field>
              <Field label="Products shown (4–12)"><TextInput type="number" min={4} max={12} value={v.newArrivals?.limit ?? 8} onChange={(e) => set({ ...v, newArrivals: { ...v.newArrivals, limit: Number(e.target.value) } })} /></Field>
              <Field label="Subtitle" className="sm:col-span-2"><TextArea rows={2} value={v.newArrivals?.subtitle ?? ""} onChange={(e) => set({ ...v, newArrivals: { ...v.newArrivals, subtitle: e.target.value } })} /></Field>
              <Field label="CTA label"><TextInput value={v.newArrivals?.ctaLabel ?? ""} onChange={(e) => set({ ...v, newArrivals: { ...v.newArrivals, ctaLabel: e.target.value } })} /></Field>
              <Field label="CTA URL" error={ctaUrlError(v.newArrivals?.ctaUrl)}><TextInput value={v.newArrivals?.ctaUrl ?? ""} onChange={(e) => set({ ...v, newArrivals: { ...v.newArrivals, ctaUrl: e.target.value } })} /></Field>
              <Field label="Collections title"><TextInput value={v.collections?.title ?? ""} onChange={(e) => set({ ...v, collections: { ...v.collections, title: e.target.value } })} /></Field>
              <Field label="Collections subtitle"><TextInput value={v.collections?.subtitle ?? ""} onChange={(e) => set({ ...v, collections: { ...v.collections, subtitle: e.target.value } })} /></Field>
              {errors._ && <p className="text-[13px] text-danger sm:col-span-2">{errors._}</p>}
            </div>
          )}
        />

        <SettingForm id="promo" title="Promo banner" summary="Two-column sale band with a big number." live
          initial={{ active: true, layout: "image-left", theme: "light", title: "", body: "", kicker: "", bigText: "", ctaLabel: "", ctaUrl: "/promotions" }}
          render={(v, set, errors) => (
            <div className="grid gap-4 sm:grid-cols-2">
              <Toggle checked={v.active !== false} onChange={(active) => set({ active })} label="Active" />
              <Field label="Theme"><Select value={v.theme ?? "light"} onChange={(e) => set({ theme: e.target.value })}><option value="light">Light</option><option value="dark">Dark</option></Select></Field>
              <Field label="Layout"><Select value={v.layout ?? "image-left"} onChange={(e) => set({ layout: e.target.value })}><option value="image-left">Image left</option><option value="image-right">Image right</option></Select></Field>
              <MediaField label="Image" value={v.image} onChange={(image) => set({ mediaId: image?.mediaId ?? null, image })} />
              <Field label="Title" className="sm:col-span-2"><TextInput value={v.title ?? ""} onChange={(e) => set({ title: e.target.value })} /></Field>
              <Field label="Body" className="sm:col-span-2"><TextArea rows={2} value={v.body ?? ""} onChange={(e) => set({ body: e.target.value })} /></Field>
              <Field label="Kicker"><TextInput value={v.kicker ?? ""} onChange={(e) => set({ kicker: e.target.value })} /></Field>
              <Field label="Big text" error={errors.bigText}><TextInput value={v.bigText ?? ""} maxLength={8} onChange={(e) => set({ bigText: e.target.value })} placeholder="50%" /></Field>
              <Field label="CTA label"><TextInput value={v.ctaLabel ?? ""} onChange={(e) => set({ ctaLabel: e.target.value })} /></Field>
              <Field label="CTA URL" error={ctaUrlError(v.ctaUrl)}><TextInput value={v.ctaUrl ?? ""} onChange={(e) => set({ ctaUrl: e.target.value })} /></Field>
            </div>
          )}
        />

        <CollectionsEditor />

        <SettingForm id="newsletter" title="Newsletter" summary="Signups land in Subscribers." live
          initial={{ title: "", subtitle: "", placeholder: "Enter your email", buttonLabel: "Submit", successMessage: "Thanks for subscribing!" }}
          render={(v, set) => (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Title"><TextInput value={v.title ?? ""} onChange={(e) => set({ title: e.target.value })} /></Field>
              <Field label="Button label"><TextInput value={v.buttonLabel ?? ""} onChange={(e) => set({ buttonLabel: e.target.value })} /></Field>
              <Field label="Subtitle" className="sm:col-span-2"><TextArea rows={2} value={v.subtitle ?? ""} onChange={(e) => set({ subtitle: e.target.value })} /></Field>
              <Field label="Placeholder"><TextInput value={v.placeholder ?? ""} onChange={(e) => set({ placeholder: e.target.value })} /></Field>
              <Field label="Success message"><TextInput value={v.successMessage ?? ""} onChange={(e) => set({ successMessage: e.target.value })} /></Field>
              <MediaField label="Background image (optional)" value={v.image} onChange={(image) => set({ mediaId: image?.mediaId ?? null, image })} />
              <div className="self-end">
                <Checkbox label="Show band on homepage" checked={v.showBand !== false} onChange={(e) => set({ showBand: e.target.checked })} />
              </div>
              <a href="/admin/subscribers" className="label self-end text-graphite underline hover:text-ink">Manage subscribers →</a>
            </div>
          )}
        />

        <SettingForm id="footer" title="Footer" summary="Columns, socials, phone and copyright. {year} is substituted on the site." live
          initial={{ blurb: "", columns: [], social: {}, phone: "", copyright: "© {year} Afreak. All rights reserved.", showCurrency: true }}
          render={(v, set) => (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Blurb" className="sm:col-span-2"><TextArea rows={2} value={v.blurb ?? ""} onChange={(e) => set({ blurb: e.target.value })} /></Field>
              <Field label="Columns (JSON)" hint="Array of {id,title,type,links}" className="sm:col-span-2">
                <TextArea rows={6} value={JSON.stringify(v.columns ?? [], null, 2)} onChange={(e) => { try { set({ columns: JSON.parse(e.target.value) }); } catch { /* keep typing */ } }} />
              </Field>
              {["facebook", "instagram", "youtube", "x", "tiktok", "pinterest"].map((key) => (
                <Field key={key} label={key}><TextInput value={v.social?.[key] ?? ""} onChange={(e) => set({ social: { ...v.social, [key]: e.target.value } })} placeholder="https://…" /></Field>
              ))}
              <Field label="Phone"><TextInput value={v.phone ?? ""} onChange={(e) => set({ phone: e.target.value })} /></Field>
              <Field label="Copyright"><TextInput value={v.copyright ?? ""} onChange={(e) => set({ copyright: e.target.value })} /></Field>
              <div className="self-end"><Checkbox label="Show currency label" checked={v.showCurrency !== false} onChange={(e) => set({ showCurrency: e.target.checked })} /></div>

              <div className="sm:col-span-2 border-t border-line pt-4">
                <p className="label mb-3 text-stone">Newsletter block</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Headline" className="sm:col-span-2">
                    <TextArea rows={2} maxLength={140} value={v.newsletter?.headline ?? ""} onChange={(e) => set({ ...v, newsletter: { ...v.newsletter, headline: e.target.value } })} />
                  </Field>
                  <Field label="Email placeholder">
                    <TextInput maxLength={40} value={v.newsletter?.placeholder ?? ""} onChange={(e) => set({ ...v, newsletter: { ...v.newsletter, placeholder: e.target.value } })} />
                  </Field>
                  <Field label="Success message">
                    <TextInput maxLength={120} value={v.newsletter?.successMessage ?? ""} onChange={(e) => set({ ...v, newsletter: { ...v.newsletter, successMessage: e.target.value } })} />
                  </Field>
                  <Field label="Consent label" hint="Use {privacy} where the link should appear">
                    <TextInput maxLength={160} value={v.newsletter?.consentLabel ?? ""} onChange={(e) => set({ ...v, newsletter: { ...v.newsletter, consentLabel: e.target.value } })} />
                  </Field>
                  <div className="self-end">
                    <Checkbox label="Require consent" checked={v.newsletter?.consentRequired !== false} onChange={(e) => set({ ...v, newsletter: { ...v.newsletter, consentRequired: e.target.checked } })} />
                  </div>
                </div>
              </div>

              <div className="sm:col-span-2 border-t border-line pt-4">
                <p className="label mb-3 text-stone">Giant wordmark</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Wordmark text" hint="Shown in uppercase at the bottom of the footer (e.g. AFREAK)">
                    <TextInput maxLength={14} value={v.wordmark?.text ?? "Afreak"} onChange={(e) => set({ ...v, wordmark: { ...v.wordmark, text: e.target.value } })} />
                  </Field>
                  <Field label="Source">
                    <Select value={v.wordmark?.source ?? "text"} onChange={(e) => set({ ...v, wordmark: { ...v.wordmark, source: e.target.value } })}>
                      <option value="text">Text</option>
                      <option value="image">Uploaded logo</option>
                    </Select>
                  </Field>
                  <Field label={`Bottom crop: ${Math.round((v.wordmark?.crop ?? 0.16) * 100)}%`}>
                    <input type="range" min="0" max="30" value={Math.round((v.wordmark?.crop ?? 0.16) * 100)} onChange={(e) => set({ ...v, wordmark: { ...v.wordmark, crop: Number(e.target.value) / 100 } })} className="w-full accent-ink" />
                  </Field>
                  <MediaField label="Wordmark image (SVG/PNG)" value={v.wordmark?.image} onChange={(image) => set({ ...v, wordmark: { ...v.wordmark, mediaId: image?.mediaId ?? null, image } })} />
                </div>
              </div>
            </div>
          )}
        />

        <SettingForm id="brand" title="Brand" summary="Wordmark and logos." live
          initial={{ name: "AFREAK", logoMediaId: null, logoLightMediaId: null }}
          render={(v, set) => (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Store name"><TextInput value={v.name ?? ""} onChange={(e) => set({ name: e.target.value })} /></Field>
              <MediaField label="Logo (dark text)" value={v.logo} onChange={(image) => set({ logoMediaId: image?.mediaId ?? null, logo: image })} />
              <MediaField label="Logo for dark backgrounds" value={v.logoLight} onChange={(image) => set({ logoLightMediaId: image?.mediaId ?? null, logoLight: image })} />
            </div>
          )}
        />

        <SettingForm id="listing" title="Listing pages" summary="Header copy for /new and /promotions." live
          initial={{ new: { title: "New Arrivals", subtitle: "" }, promotions: { title: "Promotions", subtitle: "" } }}
          render={(v, set) => (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="/new title"><TextInput value={v.new?.title ?? ""} onChange={(e) => set({ ...v, new: { ...v.new, title: e.target.value } })} /></Field>
              <Field label="/promotions title"><TextInput value={v.promotions?.title ?? ""} onChange={(e) => set({ ...v, promotions: { ...v.promotions, title: e.target.value } })} /></Field>
              <Field label="/new subtitle"><TextInput value={v.new?.subtitle ?? ""} onChange={(e) => set({ ...v, new: { ...v.new, subtitle: e.target.value } })} /></Field>
              <Field label="/promotions subtitle"><TextInput value={v.promotions?.subtitle ?? ""} onChange={(e) => set({ ...v, promotions: { ...v.promotions, subtitle: e.target.value } })} /></Field>
            </div>
          )}
        />
      </div>
    </div>
  );
}
