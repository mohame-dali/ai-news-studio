import React, { useEffect, useState } from "react";
import { Alert, Button, Flex, Input, Modal, Space, Tag, Typography } from "antd";
import { LockOutlined, LogoutOutlined, SafetyCertificateOutlined } from "@ant-design/icons";
import {
  clearStudioAccessToken,
  closeStudioAuthModal,
  getStudioAuthState,
  openStudioAuthModal,
  subscribeStudioAuthState,
  verifyAndSetStudioAccessToken,
  type StudioAuthState,
} from "@/lib/studioApiClient";

export const StudioAuthModal: React.FC = () => {
  const [authState, setAuthState] = useState<StudioAuthState>(() => getStudioAuthState());
  const [tokenInput, setTokenInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    return subscribeStudioAuthState((next) => {
      setAuthState(next);
    });
  }, []);

  const handleVerifyAndSave = async () => {
    setLocalError(null);
    setSubmitting(true);
    try {
      const result = await verifyAndSetStudioAccessToken(tokenInput);
      if (result.ok) {
        setTokenInput("");
      } else {
        setLocalError(result.error || "Jeton invalide.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = () => {
    clearStudioAccessToken();
    setTokenInput("");
    setLocalError(null);
  };

  const displayedError = localError || authState.lastError;

  return (
    <>
      {(authState.hasToken || authState.authRequiredDetected) && (
        <div className="fixed bottom-3 right-3 z-[900] flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 px-2.5 py-1.5 shadow-sm backdrop-blur-xs">
          <Tag
            icon={authState.hasToken ? <SafetyCertificateOutlined /> : <LockOutlined />}
            color={authState.hasToken ? "green" : "orange"}
            className="m-0 text-[11px]"
          >
            {authState.hasToken ? "Session Bearer (mémoire)" : "Auth requise"}
          </Tag>
          <Button
            size="small"
            type="text"
            onClick={() => openStudioAuthModal(null)}
            className="text-xs px-1.5"
          >
            {authState.hasToken ? "Remplacer" : "Saisir le jeton"}
          </Button>
          {authState.hasToken && (
            <Button
              size="small"
              danger
              type="text"
              icon={<LogoutOutlined />}
              onClick={handleLogout}
              title="Effacer le jeton en mémoire"
            >
              Déconnexion
            </Button>
          )}
        </div>
      )}

      <Modal
        open={authState.modalOpen}
        title={
          <Space>
            <LockOutlined className="text-blue-600" />
            <span>Authentification Studio (`STUDIO_ACCESS_TOKEN`)</span>
          </Space>
        }
        onCancel={closeStudioAuthModal}
        footer={[
          authState.hasToken ? (
            <Button key="logout" danger icon={<LogoutOutlined />} onClick={handleLogout}>
              Effacer le jeton
            </Button>
          ) : null,
          <Button key="cancel" onClick={closeStudioAuthModal}>
            Fermer
          </Button>,
          <Button
            key="submit"
            type="primary"
            loading={submitting}
            onClick={() => void handleVerifyAndSave()}
            disabled={!tokenInput.trim()}
          >
            Valider en mémoire
          </Button>,
        ].filter(Boolean)}
        destroyOnHidden
      >
        <Flex vertical gap="middle" className="pt-2">
          <Typography.Paragraph className="text-xs text-slate-600 dark:text-slate-300 mb-0">
            Ce serveur protège les routes <code>/api/*</code> avec un jeton Bearer (
            <code>STUDIO_ACCESS_TOKEN</code>). Par sécurité, le jeton est conservé{" "}
            <strong>uniquement en mémoire vive</strong> (jamais dans{" "}
            <code>localStorage</code>, <code>IndexedDB</code> ou l’URL) et est effacé à chaque
            rechargement de la page.
          </Typography.Paragraph>

          {displayedError && (
            <Alert type="error" showIcon title={displayedError} />
          )}

          {!displayedError && authState.statusMessage && (
            <Alert type="success" showIcon title={authState.statusMessage} />
          )}

          <div>
            <Typography.Text strong className="text-xs block mb-1">
              Jeton d’accès Bearer
            </Typography.Text>
            <Input.Password
              value={tokenInput}
              onChange={(e) => {
                setTokenInput(e.target.value);
                if (localError) setLocalError(null);
              }}
              onPressEnter={() => {
                if (tokenInput.trim() && !submitting) {
                  void handleVerifyAndSave();
                }
              }}
              placeholder="Collez le STUDIO_ACCESS_TOKEN du serveur"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </Flex>
      </Modal>
    </>
  );
};

export default StudioAuthModal;
