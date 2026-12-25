import React, { Suspense, lazy, useEffect, useState } from "react";
import { App as AntdApp, ConfigProvider, Spin, theme } from "antd";
import StartPage from "./components/StartPage/StartPage";
import StudioAuthModal from "./components/Auth/StudioAuthModal";
import { hydrateStorageFromIndexedDb, initializeStorage } from "./lib/storage";

const LazyEditPage = lazy(() => import("./components/EditPage/EditPage"));
const LazyUiLabPage = lazy(() => import("./components/UiLab/UiLabPage"));
const LazyTopicTrackerPage = lazy(() => import("./components/Tracker/TopicTrackerPage"));

function resolvePageFromLocation(): {
  page: "start" | "edit" | "ui-lab" | "tracker";
  generationId: string | null;
} {
  const path = window.location.pathname.replace(/^\/+|\/+$/g, "");
  if (path === "ui-lab") {
    return { page: "ui-lab", generationId: null };
  }
  if (path === "tracker") {
    return { page: "tracker", generationId: null };
  }
  const searchParams = new URLSearchParams(window.location.search);
  const genParam = searchParams.get("generation") || path;
  if (genParam && genParam !== "start" && genParam !== "") {
    return { page: "edit", generationId: genParam };
  }
  return { page: "start", generationId: null };
}

export function App() {
  const [currentPage, setCurrentPage] = useState<"start" | "edit" | "ui-lab" | "tracker">("start");
  const [currentGenerationId, setCurrentGenerationId] = useState<string>("arctic-climate-summit");

  useEffect(() => {
    initializeStorage();
    void hydrateStorageFromIndexedDb();

    const syncFromUrl = () => {
      const resolved = resolvePageFromLocation();
      setCurrentPage(resolved.page);
      if (resolved.generationId) {
        setCurrentGenerationId(resolved.generationId);
      }
    };

    syncFromUrl();
    window.addEventListener("popstate", syncFromUrl);
    return () => window.removeEventListener("popstate", syncFromUrl);
  }, []);

  const navigateToEditor = (generationId: string) => {
    setCurrentGenerationId(generationId);
    setCurrentPage("edit");
    window.history.pushState({}, "", `/${encodeURIComponent(generationId)}`);
  };

  const navigateToStart = () => {
    setCurrentPage("start");
    window.history.pushState({}, "", "/");
  };

  const navigateToUiLab = () => {
    setCurrentPage("ui-lab");
    window.history.pushState({}, "", "/ui-lab");
  };

  const navigateToTracker = () => {
    setCurrentPage("tracker");
    window.history.pushState({}, "", "/tracker");
  };

  return (
    <ConfigProvider
      theme={{
        algorithm: theme.defaultAlgorithm,
        token: {
          colorPrimary: "#2563eb",
          borderRadius: 8,
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
        },
      }}
    >
      <AntdApp>
        <div className="min-h-screen bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 flex flex-col">
          {currentPage === "start" ? (
            <StartPage
              onNavigateToEditor={navigateToEditor}
              onNavigateToUiLab={navigateToUiLab}
              onNavigateToTracker={navigateToTracker}
            />
          ) : currentPage === "tracker" ? (
            <Suspense
              fallback={
                <div className="flex items-center justify-center min-h-[50vh]">
                  <Spin size="large" />
                </div>
              }
            >
              <LazyTopicTrackerPage
                onNavigateHome={navigateToStart}
                onNavigateToEditor={navigateToEditor}
              />
            </Suspense>
          ) : currentPage === "ui-lab" ? (
            <Suspense
              fallback={
                <div className="flex items-center justify-center min-h-[50vh]">
                  <Spin size="large" />
                </div>
              }
            >
              <LazyUiLabPage onNavigateHome={navigateToStart} />
            </Suspense>
          ) : (
            <Suspense
              fallback={
                <div className="flex items-center justify-center min-h-[60vh]">
                  <Spin size="large" />
                </div>
              }
            >
              <LazyEditPage
                generationParamId={currentGenerationId}
                onNavigateHome={navigateToStart}
              />
            </Suspense>
          )}
          <StudioAuthModal />
        </div>
      </AntdApp>
    </ConfigProvider>
  );
}

export default App;
