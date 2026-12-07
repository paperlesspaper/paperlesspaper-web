import React, { useCallback, useEffect, useRef, useState } from "react";
import type { Canvas, FabricObject } from "fabric/es";
import classnames from "classnames";
import DeleteCurrent from "./DeleteCurrent";
import DownloadImage from "./DownloadImage";
import styles from "./activeObject.module.scss";
import EditorButton from "./EditorButton";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faBringForward,
  faSendBackward,
  faRotate,
} from "@fortawesome/pro-solid-svg-icons";
import { Trans } from "react-i18next";
import { useImageEditorContext } from "./ImageEditor";

function LayerButtons({
  canvas,
  object,
}: {
  canvas: Canvas;
  object: FabricObject;
}) {
  const [, refresh] = React.useReducer((revision: number) => revision + 1, 0);
  useEffect(() => {
    const added = canvas.on("object:added", refresh);
    const removed = canvas.on("object:removed", refresh);
    return () => {
      added();
      removed();
    };
  }, [canvas]);

  const objects = canvas.getObjects();
  const index = objects.indexOf(object);
  if (index < 0 || objects.length < 2) return null;

  const move = (
    forward: boolean,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    const moved = forward
      ? canvas.bringObjectForward(object)
      : canvas.sendObjectBackwards(object);
    if (!moved) return;
    canvas.requestRenderAll();
    canvas.fire("object:modified", { target: object, e: event.nativeEvent });
    refresh();
  };

  return (
    <>
      <EditorButton
        text={<Trans>Layer up</Trans>}
        icon={<FontAwesomeIcon icon={faBringForward} />}
        disabled={index === objects.length - 1}
        onClick={(event: React.MouseEvent<HTMLButtonElement>) =>
          move(true, event)
        }
      />
      <EditorButton
        text={<Trans>Layer down</Trans>}
        icon={<FontAwesomeIcon icon={faSendBackward} />}
        disabled={index === 0}
        onClick={(event: React.MouseEvent<HTMLButtonElement>) =>
          move(false, event)
        }
      />
    </>
  );
}

export default function ActiveObject({ children, type }: any) {
  const { imageEditorTools, fabricRef }: any = useImageEditorContext();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [isAtEnd, setIsAtEnd] = useState(true);
  const [isAtStart, setIsAtStart] = useState(true);

  const updateScrollState = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atStart = el.scrollLeft <= 1;
    const atEnd = el.scrollWidth - el.clientWidth <= el.scrollLeft + 1;
    setIsAtStart(atStart);
    setIsAtEnd(atEnd);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateScrollState();
    const onScroll = () => updateScrollState();
    el.addEventListener("scroll", onScroll, { passive: true });
    const resizeObserver = new ResizeObserver(updateScrollState);
    resizeObserver.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      resizeObserver.disconnect();
    };
  }, [updateScrollState]);

  if (imageEditorTools.activeObject?.type === type)
    return (
      <div
        ref={scrollRef}
        className={classnames(styles.activeObject, {
          [styles.atStart]: isAtStart,
          [styles.atEnd]: isAtEnd,
        })}
      >
        <EditorButton
          id="rotateScreen"
          onClick={imageEditorTools.rotateScreen}
          kind="secondary"
          text={<Trans>Rotate</Trans>}
          icon={<FontAwesomeIcon icon={faRotate} />}
        />
        {imageEditorTools.activeObject && (
          <LayerButtons
            canvas={fabricRef.current}
            object={imageEditorTools.activeObject}
          />
        )}
        {children}
        {imageEditorTools.activeObject?.type && <DeleteCurrent />}
        <DownloadImage />
      </div>
    );
  return null;
}
