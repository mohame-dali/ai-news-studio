import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  App,
  Button,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Typography,
} from "antd";
import {
  ArrowLeftOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  ExportOutlined,
  PlusOutlined,
  SearchOutlined,
  SyncOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import {
  TRACKER_FORMAT_OPTIONS,
  TRACKER_SERIES_OPTIONS,
  TRACKER_STATUS_LABELS,
  TRACKER_STATUS_ORDER,
  TRACKER_STYLE_OPTIONS,
  computeTrackerCounts,
  deleteTrackerItem,
  exportTrackerItemsToCsv,
  getUnansweredQuestionWarning,
  hydrateTrackerFromIndexedDb,
  loadTrackerItems,
  parseTrackerBackupJsonWithReport,
  replaceAllTrackerItems,
  saveTrackerItem,
  serializeTrackerBackupJson,
  subscribeTrackerChanges,
  syncTrackerWithSavedEditions,
  updateTrackerItemStatus,
  validateTiktokUrl,
  type TrackerEditionSeed,
  type TrackerFormat,
  type TrackerItem,
  type TrackerStatus,
} from "@/lib/topicTracker";
import { getGeneration, getProjectList, hydrateStorageFromIndexedDb } from "@/lib/storage";

const { Title, Text } = Typography;

interface TopicTrackerPageProps {
  onNavigateHome: () => void;
  onNavigateToEditor: (generationId: string) => void;
}

type FilterValue = "all" | TrackerStatus;

interface TrackerFormValues {
  title: string;
  editionId?: string;
  format: TrackerFormat;
  stylePreset: string;
  status: TrackerStatus;
  plannedDate?: string;
  publishedAt?: string;
  tiktokUrl?: string;
  notes?: string;
  seriesName?: string;
  episodeNumber?: number | string;
}

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const MAX_TRACKER_IMPORT_BYTES = 1 * 1024 * 1024;

function formatDateFr(isoDate?: string): string {
  if (!isoDate) return "—";
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return isoDate;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export const TopicTrackerPage: React.FC<TopicTrackerPageProps> = ({
  onNavigateHome,
  onNavigateToEditor,
}) => {
  const { message } = App.useApp();
  const [items, setItems] = useState<TrackerItem[]>(() => loadTrackerItems());
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<FilterValue>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<TrackerItem | null>(null);
  const [form] = Form.useForm<TrackerFormValues>();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([
      hydrateStorageFromIndexedDb(),
      hydrateTrackerFromIndexedDb(),
    ])
      .then(([, hydrated]) => {
        if (!active) return;
        setItems(hydrated);
      })
      .catch((err) => {
        if (!active) return;
        const msg =
          err instanceof Error
            ? err.message
            : "Impossible de charger le suivi depuis IndexedDB.";
        message.error(
          `Synchronisation du suivi impossible : ${msg} Les données locales affichées peuvent être obsolètes.`
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Cross-tab invalidation: when another tab changes the tracker (save,
  // status, delete, import, sync), re-hydrate from IndexedDB/localStorage
  // instead of trusting this tab's in-memory cache. The subscription
  // coalesces notifications, so a hydrate round-trip cannot ping-pong.
  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeTrackerChanges(() => {
      void hydrateTrackerFromIndexedDb().then((hydrated) => {
        if (active) setItems(hydrated);
      });
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const counts = useMemo(() => computeTrackerCounts(items), [items]);

  // Non-blocking editorial warning: for items linked to an edition, compare
  // the opening segment (headline) with the closing segment of the linked
  // generation's manuscript (`tab.manuscript.segments[].text`). A question
  // headline whose closing shares no content word with it is flagged —
  // as a warning only, never as an export blocker.
  const scriptWarnings = useMemo(() => {
    const warnings = new Map<string, string>();
    for (const item of items) {
      if (!item.editionId) continue;
      try {
        const gen = getGeneration(item.editionId);
        const tab = gen?.data?.find(
          (t) => (t?.manuscript?.segments?.length ?? 0) > 0
        );
        const segments = tab?.manuscript?.segments ?? [];
        if (segments.length < 2) continue;
        const headline = (segments[0].text || "").trim();
        const closing = (segments[segments.length - 1].text || "").trim();
        const warning = getUnansweredQuestionWarning(headline, closing);
        if (warning) warnings.set(item.id, warning);
      } catch {
        // Generation not loaded in this tab — no warning is shown.
      }
    }
    return warnings;
  }, [items]);

  const savedProjects = modalOpen ? getProjectList() : [];

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter !== "all" && item.status !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.notes.toLowerCase().includes(q) ||
        item.stylePreset.toLowerCase().includes(q) ||
        item.format.toLowerCase().includes(q) ||
        (item.seriesName?.toLowerCase().includes(q) ?? false) ||
        (item.editionId?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [items, searchQuery, statusFilter]);

  const openCreateModal = () => {
    setEditingItem(null);
    form.resetFields();
    form.setFieldsValue({
      title: "",
      format: "9:16",
      stylePreset: "e24-modern",
      status: "a_faire",
      notes: "",
      seriesName: undefined,
      episodeNumber: undefined,
    });
    setModalOpen(true);
  };

  const openEditModal = (item: TrackerItem) => {
    setEditingItem(item);
    form.resetFields();
    form.setFieldsValue({
      title: item.title,
      editionId: item.editionId,
      format: item.format,
      stylePreset: item.stylePreset,
      status: item.status,
      plannedDate: item.plannedDate,
      publishedAt: item.publishedAt,
      tiktokUrl: item.tiktokUrl,
      notes: item.notes,
      seriesName: item.seriesName,
      episodeNumber: item.episodeNumber,
    });
    setModalOpen(true);
  };

  const handleSubmitForm = async () => {
    try {
      const values = await form.validateFields();
      const saved = saveTrackerItem({
        ...(editingItem ? { id: editingItem.id } : {}),
        title: values.title,
        editionId: values.editionId,
        format: values.format,
        stylePreset: values.stylePreset,
        status: values.status,
        plannedDate: values.plannedDate,
        publishedAt: values.publishedAt,
        tiktokUrl: values.tiktokUrl,
        notes: values.notes ?? "",
        seriesName: values.seriesName,
        episodeNumber:
          values.episodeNumber === undefined || values.episodeNumber === ""
            ? undefined
            : Number(values.episodeNumber),
      });
      setItems(loadTrackerItems());
      setModalOpen(false);
      setEditingItem(null);
      message.success(
        editingItem
          ? `Sujet mis à jour\u00a0: «\u00a0${saved.title}\u00a0».`
          : `Sujet ajouté\u00a0: «\u00a0${saved.title}\u00a0».`
      );
    } catch (err) {
      if (err && typeof err === "object" && "errorFields" in err) {
        return;
      }
      const msg = err instanceof Error ? err.message : "Impossible d’enregistrer le sujet.";
      message.error(msg);
    }
  };

  const handleInlineStatusChange = (id: string, nextStatus: TrackerStatus) => {
    const updated = updateTrackerItemStatus(id, nextStatus);
    if (!updated) return;
    setItems(loadTrackerItems());
    message.success(
      `Statut mis à jour\u00a0: ${TRACKER_STATUS_LABELS[nextStatus]}.`
    );
  };

  const handleDelete = (id: string) => {
    if (deleteTrackerItem(id)) {
      setItems(loadTrackerItems());
      message.success("Sujet supprimé du suivi.");
    }
  };

  const handleSyncEditions = () => {
    const projects = getProjectList();
    const seeds: TrackerEditionSeed[] = projects.map((proj) => {
      const gen = getGeneration(proj.id);
      const exportType = gen?.config?.exportDefaults?.exportType || "";
      const isHorizontal =
        exportType === "Horizontal" || exportType === "16:9";
      const preset = gen?.config?.player?.stylePreset || "e24-modern";
      const hasScript = Boolean(
        gen?.data?.some((tab) => (tab.manuscript?.segments?.length ?? 0) > 0)
      );
      return {
        id: proj.id,
        title: proj.name || proj.id,
        format: isHorizontal ? "16:9" : "9:16",
        stylePreset: String(preset),
        hasScript,
        updatedAt: gen?.updatedAt,
      };
    });
    const res = syncTrackerWithSavedEditions(items, seeds);
    setItems(res.items);
    if (res.addedCount > 0) {
      message.success(
        `${res.addedCount} édition${res.addedCount > 1 ? "s" : ""} synchronisée${res.addedCount > 1 ? "s" : ""}.`
      );
    } else {
      message.info("Toutes les éditions sauvegardées sont déjà suivies.");
    }
  };

  const handleExportCsv = () => {
    const csv = exportTrackerItemsToCsv(filteredItems);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(
      `suivi-tiktok-${stamp}.csv`,
      `\uFEFF${csv}`,
      "text/csv;charset=utf-8"
    );
    if (filteredItems.length < items.length) {
      message.warning(
        `Export CSV téléchargé : ${filteredItems.length} entrée(s) sur ${items.length} — seules les entrées filtrées sont exportées, contrairement à l’export JSON complet.`
      );
    } else {
      message.success("Export CSV téléchargé.");
    }
  };

  const handleExportJson = () => {
    const json = serializeTrackerBackupJson(items);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(
      `suivi-tiktok-${stamp}.json`,
      json,
      "application/json;charset=utf-8"
    );
    message.success("Sauvegarde JSON téléchargée.");
  };

  const handleImportJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_TRACKER_IMPORT_BYTES) {
      message.error(
        "Fichier trop volumineux : l’import JSON du suivi est limité à 1 Mo."
      );
      return;
    }
    try {
      const raw = await file.text();
      const report = parseTrackerBackupJsonWithReport(raw);
      const existingIds = new Set(items.map((item) => item.id));
      const created = report.items.filter((item) => !existingIds.has(item.id)).length;
      const updated = report.items.length - created;
      if (report.items.length === 0) {
        message.warning(
          `Aucune entrée valide importée${report.skipped > 0 ? ` (${report.skipped} entrée(s) ignorée(s))` : ""}.`
        );
        return;
      }
      Modal.confirm({
        title: "Importer ce fichier de suivi ?",
        content: `${report.items.length} entrée(s) valide(s) seront importées (${created} nouvelle(s), ${updated} mise(s) à jour) et écraseront les entrées existantes portant le même identifiant.${report.skipped > 0 ? ` ${report.skipped} entrée(s) corrompue(s) seront ignorée(s).` : ""}`,
        okText: "Importer",
        cancelText: "Annuler",
        onOk: () => {
          const merged = new Map<string, TrackerItem>();
          for (const existing of items) {
            merged.set(existing.id, existing);
          }
          for (const item of report.items) {
            merged.set(item.id, item);
          }
          const next = replaceAllTrackerItems(Array.from(merged.values()));
          setItems(next);
          message.success(
            `${created} entrée(s) créée(s), ${updated} mise(s) à jour${report.skipped > 0 ? `, ${report.skipped} ignorée(s)` : ""}.`
          );
        },
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Fichier JSON de suivi invalide.";
      message.error(msg);
    }
  };

  const filterButtons: Array<{ value: FilterValue; label: string; count: number }> = [
    { value: "all", label: "Tous", count: counts.total },
    { value: "a_faire", label: "À faire", count: counts.a_faire },
    { value: "script_pret", label: "Script prêt", count: counts.script_pret },
    { value: "video_prete", label: "Vidéo prête", count: counts.video_prete },
    { value: "publie_tiktok", label: "Publié sur TikTok", count: counts.publie_tiktok },
  ];

  const statusTextColor = (status: TrackerStatus): string => {
    switch (status) {
      case "publie_tiktok":
        return "text-emerald-700 dark:text-emerald-400";
      case "video_prete":
        return "text-blue-700 dark:text-blue-400";
      case "script_pret":
        return "text-amber-700 dark:text-amber-400";
      default:
        return "text-slate-600 dark:text-slate-400";
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Top Bar Contract: Breadcrumb / Title — Return — Primary Action */}
      <header className="sticky top-0 z-20 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-6 py-3.5">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onNavigateHome}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ArrowLeftOutlined className="text-xs" />
              <span>Accueil</span>
            </button>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
              /
            </span>
            <h1 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap truncate m-0">
              Suivi éditorial et TikTok
            </h1>
          </div>

          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={openCreateModal}
            data-testid="tracker-new-btn"
            className="whitespace-nowrap shrink-0"
          >
            Nouveau sujet
          </Button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-6 space-y-6">
        {/* Compact Summary Counter Strip */}
        <section
          aria-label="Résumé des statuts"
          className="grid grid-cols-2 md:grid-cols-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800"
        >
          <div className="px-5 py-4">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              À faire
            </div>
            <div
              className="mt-1 text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums"
              data-testid="tracker-count-a_faire"
            >
              {counts.a_faire}
            </div>
          </div>
          <div className="px-5 py-4">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Script prêt
            </div>
            <div
              className="mt-1 text-2xl font-semibold text-amber-700 dark:text-amber-400 tabular-nums"
              data-testid="tracker-count-script_pret"
            >
              {counts.script_pret}
            </div>
          </div>
          <div className="px-5 py-4">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Vidéo prête
            </div>
            <div
              className="mt-1 text-2xl font-semibold text-blue-700 dark:text-blue-400 tabular-nums"
              data-testid="tracker-count-video_prete"
            >
              {counts.video_prete}
            </div>
          </div>
          <div className="px-5 py-4">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Publié sur TikTok
            </div>
            <div
              className="mt-1 text-2xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums"
              data-testid="tracker-count-publie_tiktok"
            >
              {counts.publie_tiktok}
            </div>
          </div>
        </section>

        {/* Filter & Actions Toolbar */}
        <section className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div
            role="tablist"
            aria-label="Filtrer par statut"
            className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-800/80 rounded-lg"
          >
            {filterButtons.map((btn) => {
              const active = statusFilter === btn.value;
              return (
                <button
                  key={btn.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(btn.value)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                  }`}
                >
                  {btn.label}
                  <span className="ml-1.5 text-slate-400 tabular-nums">
                    {btn.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Input
              allowClear
              prefix={<SearchOutlined className="text-slate-400" />}
              placeholder="Rechercher un sujet, style ou note…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-60"
              data-testid="tracker-search-input"
            />
            <Button
              icon={<SyncOutlined />}
              onClick={handleSyncEditions}
              data-testid="tracker-sync-btn"
              className="whitespace-nowrap shrink-0"
            >
              Synchroniser les éditions
            </Button>
            <Button
              icon={<DownloadOutlined />}
              onClick={handleExportCsv}
              className="whitespace-nowrap shrink-0"
            >
              Export CSV
            </Button>
            <Button
              icon={<DownloadOutlined />}
              onClick={handleExportJson}
              className="whitespace-nowrap shrink-0"
            >
              Export JSON
            </Button>
            <Button
              icon={<UploadOutlined />}
              onClick={() => fileInputRef.current?.click()}
              className="whitespace-nowrap shrink-0"
            >
              Importer JSON
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={handleImportJsonFile}
            />
          </div>
        </section>

        {/* High-Density Editorial Table */}
        <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
          {loading ? (
            <div className="p-6 space-y-3">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-10 rounded bg-slate-100 dark:bg-slate-800 animate-pulse"
                />
              ))}
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="px-6 py-14 text-center max-w-lg mx-auto">
              <Title level={5} className="!mb-1 !text-slate-900 dark:!text-slate-100">
                {items.length === 0
                  ? "Aucun sujet enregistré pour le moment"
                  : "Aucun sujet ne correspond à votre filtre"}
              </Title>
              <Text className="block text-sm text-slate-500 dark:text-slate-400 mb-5">
                {items.length === 0
                  ? "Ajoutez un sujet TikTok ou synchronisez vos éditions existantes pour démarrer votre tableau de bord éditorial."
                  : "Modifiez le terme recherché ou sélectionnez «\u00a0Tous\u00a0» pour afficher l’ensemble de vos entrées."}
              </Text>
              <div className="flex items-center justify-center gap-3">
                <Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>
                  Ajouter un sujet
                </Button>
                <Button icon={<SyncOutlined />} onClick={handleSyncEditions}>
                  Synchroniser les éditions
                </Button>
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse" data-testid="tracker-table">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900 text-xs font-medium text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-4">Sujet et notes</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Format</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Style</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Statut</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Prévu</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Publié</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Lien TikTok</th>
                    <th className="py-2.5 px-4 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800 text-sm">
                  {filteredItems.map((item) => {
                    const safeUrl = item.tiktokUrl
                      ? validateTiktokUrl(item.tiktokUrl)
                      : null;
                    const href = safeUrl && safeUrl.ok ? safeUrl.value : undefined;
                    return (
                      <tr
                        key={item.id}
                        data-testid={`tracker-row-${item.id}`}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                      >
                        <td className="py-2.5 px-4 min-w-[240px] max-w-[380px]">
                          <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                            {item.title}
                          </div>
                          {item.seriesName && (
                            <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              {item.seriesName}
                              {item.episodeNumber !== undefined
                                ? ` · Épisode ${item.episodeNumber}`
                                : ""}
                            </div>
                          )}
                          {(item.notes || item.editionId) && (
                            <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              {item.editionId ? (
                                <span className="font-mono">{item.editionId}</span>
                              ) : null}
                              {item.editionId && item.notes ? (
                                <span aria-hidden="true"> · </span>
                              ) : null}
                              {item.notes || null}
                            </div>
                          )}
                          {scriptWarnings.get(item.id) && (
                            <div className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                              {scriptWarnings.get(item.id)}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-xs text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                          {item.format}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {item.stylePreset}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <Select
                            size="small"
                            value={item.status}
                            aria-label={`Statut de ${item.title}`}
                            onChange={(val) =>
                              handleInlineStatusChange(item.id, val as TrackerStatus)
                            }
                            className={`w-40 ${statusTextColor(item.status)}`}
                            options={TRACKER_STATUS_ORDER.map((s) => ({
                              value: s,
                              label: TRACKER_STATUS_LABELS[s],
                            }))}
                            data-testid={`tracker-status-select-${item.id}`}
                          />
                        </td>
                        <td className="py-2.5 px-3 text-xs text-slate-600 dark:text-slate-400 tabular-nums whitespace-nowrap">
                          {formatDateFr(item.plannedDate)}
                        </td>
                        <td className="py-2.5 px-3 text-xs text-slate-600 dark:text-slate-400 tabular-nums whitespace-nowrap">
                          {formatDateFr(item.publishedAt)}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {href ? (
                            <a
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                            >
                              <span>Voir sur TikTok</span>
                              <ExportOutlined className="text-[11px]" />
                            </a>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {item.editionId && (
                              <Button
                                size="small"
                                type="link"
                                onClick={() => onNavigateToEditor(item.editionId!)}
                                className="px-1.5"
                              >
                                Ouvrir
                              </Button>
                            )}
                            <Button
                              size="small"
                              type="text"
                              icon={<EditOutlined />}
                              aria-label={`Modifier ${item.title}`}
                              onClick={() => openEditModal(item)}
                            />
                            <Popconfirm
                              title="Supprimer ce sujet du suivi\u00a0?"
                              okText="Supprimer"
                              cancelText="Annuler"
                              okButtonProps={{ danger: true }}
                              onConfirm={() => handleDelete(item.id)}
                            >
                              <Button
                                size="small"
                                type="text"
                                danger
                                icon={<DeleteOutlined />}
                                aria-label={`Supprimer ${item.title}`}
                              />
                            </Popconfirm>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>

      {/* Create / Edit Modal */}
      <Modal
        title={editingItem ? "Modifier le sujet" : "Nouveau sujet de suivi"}
        open={modalOpen}
        onOk={handleSubmitForm}
        onCancel={() => {
          setModalOpen(false);
          setEditingItem(null);
        }}
        okText={editingItem ? "Enregistrer" : "Ajouter"}
        cancelText="Annuler"
        destroyOnHidden
      >
        <Form form={form} layout="vertical" className="mt-4">
          <Form.Item
            name="title"
            label="Titre du sujet"
            rules={[{ required: true, message: "Saisissez un titre de sujet." }]}
          >
            <Input placeholder="Ex.\u00a0: Accord européen sur l’énergie solaire" />
          </Form.Item>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Form.Item name="format" label="Format">
              <Select options={TRACKER_FORMAT_OPTIONS} />
            </Form.Item>
            <Form.Item name="stylePreset" label="Style visuel">
              <Select options={TRACKER_STYLE_OPTIONS} />
            </Form.Item>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Form.Item name="status" label="Statut">
              <Select
                options={TRACKER_STATUS_ORDER.map((s) => ({
                  value: s,
                  label: TRACKER_STATUS_LABELS[s],
                }))}
              />
            </Form.Item>
            <Form.Item name="editionId" label="Édition liée (optionnel)">
              <Select
                allowClear
                placeholder="Aucune édition liée"
                options={savedProjects.map((p) => ({
                  value: p.id,
                  label: p.name || p.id,
                }))}
              />
            </Form.Item>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Form.Item name="seriesName" label="Rubrique / série (optionnel)">
              <Select
                allowClear
                placeholder="Aucune série"
                options={TRACKER_SERIES_OPTIONS}
              />
            </Form.Item>
            <Form.Item name="episodeNumber" label="Numéro d’épisode (optionnel)">
              <Input type="number" min={1} step={1} placeholder="Ex. : 12" />
            </Form.Item>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Form.Item name="plannedDate" label="Date prévue">
              <Input type="date" />
            </Form.Item>
            <Form.Item name="publishedAt" label="Date de publication">
              <Input type="date" />
            </Form.Item>
          </div>

          <Form.Item
            name="tiktokUrl"
            label="Lien TikTok (optionnel)"
            rules={[
              {
                validator: async (_, value) => {
                  const res = validateTiktokUrl(value);
                  if (!res.ok) {
                    throw new Error(res.error);
                  }
                },
              },
            ]}
          >
            <Input placeholder="https://www.tiktok.com/@votrechaine/video/..." />
          </Form.Item>

          <Form.Item name="notes" label="Notes éditoriales">
            <Input.TextArea
              rows={3}
              placeholder="Angle éditorial, source à vérifier, accroche prévue…"
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default TopicTrackerPage;
