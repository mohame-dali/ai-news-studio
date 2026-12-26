import React, { FC, useMemo } from "react";
import { ManuscriptType, ProcessedManuscript, SegmentType } from "@/types";
import { Flex, Form, Button } from "antd";
import { PlusOutlined } from "@ant-design/icons";
import Segment from "./Segment";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { cameraMovements, moods, textPlacements } from "@/lib/constants";
import { fr } from "@/lib/i18n";
import {
  buildSegmentInputs,
  deriveLocalStaleInfo,
  preferGraphStaleInfo,
} from "@/lib/cockpitStale";
import { checkSegmentStale } from "@/lib/staleGraph";
import { useGlobalState } from "@/state/globalState";

interface Props {
  index: number;
  manuscript: ManuscriptType;
}

export const SegmentList: FC<Props> = ({ index, manuscript }) => {
  const form = Form.useFormInstance();
  // Configuration et manuscrits traités (même store que `PreviewOutput`) :
  // la voix par défaut et le preset du lecteur sont nécessaires pour
  // construire les entrées du graphe exactement comme l'enregistreur
  // d'export ; le segment traité est prioritaire pour le script.
  const config = useGlobalState((state) => state.config.config);
  const processedManuscripts = useGlobalState(
    (state) => state.processedManuscripts
  );
  // Segments traités par id (et méta du manuscrit traité qui les porte),
  // pour construire les entrées du graphe comme l'enregistreur.
  const processedById = useMemo(() => {
    const byId = new Map<string, ProcessedManuscript["segments"][number]>();
    const metaById = new Map<string, ProcessedManuscript["meta"]>();
    for (const m of processedManuscripts ?? []) {
      for (const s of m?.segments ?? []) {
        const id = String(s.id);
        if (!byId.has(id)) {
          byId.set(id, s);
          metaById.set(id, m.meta);
        }
      }
    }
    return { byId, metaById };
  }, [processedManuscripts]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  return (
    <Form.List name={[index, "manuscript", "segments"]}>
      {(segments, { add, remove, move }) => {
        const segmentList: SegmentType[] =
          form.getFieldValue(["tabs", index, "manuscript", "segments"]) || [];

        function handleDuplicate(segmentNumber: number) {
          const currentValue = form.getFieldValue([
            "tabs",
            index,
            "manuscript",
            "segments",
            segmentNumber,
          ]);
          add(
            {
              ...currentValue,
              id: `seg-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            },
            segmentNumber + 1
          );
        }

        function handleAdd(position: number) {
          add(
            {
              id: `seg-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
              mood: moods[0]?.id || "neutral",
              cameraMovement: cameraMovements[0]?.id || "zoom-in",
              style: textPlacements[0]?.id || "bottom",
              type: "segment",
              text: "",
              texts: [],
            },
            position + 1
          );
        }

        function handleDragEnd(event: DragEndEvent) {
          const { active, over } = event;
          if (over && active.id !== over.id) {
            const oldIndex = segmentList.findIndex(
              (item) => String(item.id) === String(active.id)
            );
            const newIndex = segmentList.findIndex(
              (item) => String(item.id) === String(over.id)
            );
            if (oldIndex !== -1 && newIndex !== -1) {
              move(oldIndex, newIndex);
            }
          }
        }

        const items = segmentList.map((s) => String(s.id));

        return (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext
              items={items}
              strategy={verticalListSortingStrategy}
            >
              <Flex vertical gap="middle">
                {segments.map((segment, segmentIdx) => {
                  const segItem = segmentList[segment.name] || {};
                  const id = segItem.id || `seg-${segmentIdx}`;
                  const position = segmentIdx;
                  // Fraîcheur : le graphe de dépendances est le producteur
                  // préféré quand il a enregistré un rendu pour ce segment ;
                  // sinon la dérivation locale de secours. Les entrées sont
                  // construites comme l'enregistreur d'export (voir
                  // `buildSegmentInputs`, `src/lib/cockpitStale.ts`).
                  const segmentId = String(id);
                  const staleInfo = preferGraphStaleInfo(
                    deriveLocalStaleInfo(segItem),
                    checkSegmentStale(
                      segmentId,
                      buildSegmentInputs({
                        segment: segItem,
                        processedSegment: processedById.byId.get(segmentId),
                        meta:
                          processedById.metaById.get(segmentId) ??
                          form.getFieldValue([
                            "tabs",
                            index,
                            "manuscript",
                            "meta",
                          ]) ??
                          manuscript.meta,
                        defaultVoice: config?.people?.default?.voice,
                        stylePreset: config?.player?.stylePreset,
                      })
                    )
                  );

                  return (
                    <Segment
                      key={id}
                      id={id}
                      manuscriptIndex={index}
                      position={position}
                      staleInfo={staleInfo}
                      onDuplicate={() => handleDuplicate(position)}
                      onAdd={() => handleAdd(position)}
                      onRemove={() => remove(position)}
                    />
                  );
                })}

                {segments.length === 0 && (
                  <div className="p-8 border-2 border-dashed border-gray-300 dark:border-gray-700 rounded-xl text-center">
                    <p className="text-gray-500 mb-3">{fr.editor.noSegments}</p>
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => handleAdd(0)}
                    >
                      {fr.editor.addFirstSegment}
                    </Button>
                  </div>
                )}
              </Flex>
            </SortableContext>
          </DndContext>
        );
      }}
    </Form.List>
  );
};

export default SegmentList;
