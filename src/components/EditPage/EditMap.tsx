import React, { FC } from "react";
import { MapType, MediaAssetType } from "@/types";
import { Button, Flex, Form, Input, InputNumber, Modal, Space, Typography } from "antd";
import MapComponent from "../Map/MapComponent";
import ReplaceMedia from "./ReplaceMedia";
import { fr } from "@/lib/i18n";

interface Props {
  map?: MapType;
  onClose: () => void;
  onSave: (asset?: MediaAssetType) => void;
  alternativeMedia?: MediaAssetType[];
}

const QUICK_MAP_PRESETS = [
  { label: "Paris", lat: 48.8566, lon: 2.3522, zoom: 6 },
  { label: "Bruxelles", lat: 50.8503, lon: 4.3517, zoom: 6 },
  { label: "Strasbourg", lat: 48.5734, lon: 7.7521, zoom: 6 },
  { label: "Francfort (BCE)", lat: 50.1109, lon: 8.6821, zoom: 6 },
  { label: "Washington", lat: 38.9072, lon: -77.0369, zoom: 5 },
] as const;

export const EditMap: FC<Props> = ({
  map,
  onClose,
  onSave,
  alternativeMedia = [],
}) => {
  const [form] = Form.useForm();

  const initialValues = {
    lat: map?.location?.lat ?? 48.8566,
    lon: map?.location?.lon ?? 2.3522,
    zoomStart: map?.location?.zoomStart ?? 6,
    byline: map?.byline || "Données cartographiques hors-ligne / Natural Earth",
  };

  const handleFinish = (values: {
    lat: number;
    lon: number;
    zoomStart: number;
    byline?: string;
  }) => {
    const updatedMap: MapType = {
      type: "map",
      byline: values.byline,
      location: {
        lat: Number(values.lat) || 0,
        lon: Number(values.lon) || 0,
        zoomStart: Number(values.zoomStart) || 6,
      },
    };
    onSave(updatedMap);
    onClose();
  };

  return (
    <Modal
      open
      title={fr.media.editMapTitle}
      onCancel={onClose}
      onOk={() => form.submit()}
      width={680}
      okText={fr.media.saveChanges}
      cancelText={fr.editor.cancel}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={initialValues}
        onFinish={handleFinish}
      >
        <Form.Item shouldUpdate className="mb-3">
          {() => {
            const lat = Number(form.getFieldValue("lat") ?? 48.8566);
            const lon = Number(form.getFieldValue("lon") ?? 2.3522);
            const zoom = Number(form.getFieldValue("zoomStart") ?? 6);
            return (
              <div className="space-y-2">
                <div className="h-64 rounded-lg overflow-hidden border border-gray-200 dark:border-gray-700">
                  <MapComponent
                    location={{ lat, lon, zoomStart: zoom }}
                    zoom={zoom}
                    interactive
                    onLocationChange={(coords) => {
                      form.setFieldsValue({
                        lat: coords.lat,
                        lon: coords.lon,
                      });
                    }}
                  />
                </div>
                <Flex gap={6} wrap="wrap" align="center">
                  <Typography.Text type="secondary" className="text-[11px]">
                    Repères rapides :
                  </Typography.Text>
                  {QUICK_MAP_PRESETS.map((preset) => (
                    <Button
                      key={preset.label}
                      size="small"
                      type="default"
                      onClick={() =>
                        form.setFieldsValue({
                          lat: preset.lat,
                          lon: preset.lon,
                          zoomStart: preset.zoom,
                        })
                      }
                    >
                      {preset.label}
                    </Button>
                  ))}
                </Flex>
              </div>
            );
          }}
        </Form.Item>

        <Space className="w-full flex flex-wrap" size="large">
          <Form.Item name="lat" label={fr.media.latitude} rules={[{ required: true }]}>
            <InputNumber min={-85} max={85} step={0.01} precision={4} style={{ width: 140 }} />
          </Form.Item>
          <Form.Item name="lon" label={fr.media.longitude} rules={[{ required: true }]}>
            <InputNumber min={-180} max={180} step={0.01} precision={4} style={{ width: 140 }} />
          </Form.Item>
          <Form.Item name="zoomStart" label={fr.media.zoomLevel}>
            <InputNumber min={2} max={18} step={1} style={{ width: 120 }} />
          </Form.Item>
        </Space>

        <Form.Item name="byline" label={fr.media.mapAttribution}>
          <Input placeholder="Ex : Natural Earth / Données cartographiques hors-ligne" />
        </Form.Item>

        <ReplaceMedia
          alternativeMedia={alternativeMedia}
          onSelectMedia={(selected) => {
            onSave(selected);
            onClose();
          }}
        />
      </Form>
    </Modal>
  );
};

export default EditMap;
