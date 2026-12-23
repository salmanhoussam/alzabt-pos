/**
 * The owner's review of edits made on the phone: old → new per field, then apply or discard.
 * Nothing here changes a product until «apply» is pressed; main refuses an apply whose review is out of date.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { PhoneEditPreviewDto } from "../../shared/ipcContract";
import { ApiError, call, errorText, newIdempotencyKey, pos } from "../api";
import { useT } from "../i18n";

export function PhoneEditReview(props: { onClose: () => void; onApplied: () => void | Promise<void> }) {
  const { t } = useT();
  const [preview, setPreview] = useState<PhoneEditPreviewDto | null>(null);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // One identity per intended apply: a retry after a lost answer returns the recorded result.
  const applyId = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await call(pos().previewPhoneEdits());
      setPreview(next);
      const found: Record<string, string> = {};
      for (const item of next.items.filter((i) => i.hasNewPhoto)) {
        const photo = await call(pos().phoneEditPhoto({ productId: item.productId }));
        if (photo.dataUrl) found[item.productId] = photo.dataUrl;
      }
      setPhotos(found);
    } catch (e) {
      setMessage(errorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const ready = preview?.items.filter((i) => i.outcome === "apply").length ?? 0;

  const apply = async () => {
    if (busy || !preview || ready === 0) return;
    setBusy(true);
    setMessage("");
    applyId.current ??= newIdempotencyKey();
    try {
      const result = await call(pos().applyPhoneEdits({ applyId: applyId.current, digest: preview.digest }));
      applyId.current = null;
      setMessage(t("phoneEdit.done").replace("{a}", String(result.applied)).replace("{s}", String(result.setAside)));
      await load();
      await props.onApplied();
    } catch (e) {
      if (e instanceof ApiError && e.code === "PREVIEW_STALE") {
        applyId.current = null;
        await load();
        setMessage(t("phoneEdit.stale"));
      } else {
        setMessage(errorText(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const discard = async (productId: string) => {
    if (busy || !window.confirm(t("phoneEdit.discardAsk"))) return;
    setBusy(true);
    try {
      await call(pos().discardPhoneEdit({ productId }));
      await load();
      await props.onApplied();
    } catch (e) {
      setMessage(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const shown = (field: string, value: string): string => {
    if (field === "isOnlineVisible") return t(value === "1" ? "phoneEdit.yes" : "phoneEdit.no");
    return value === "" ? "—" : value;
  };

  return (
    <div className="overlay">
      <div className="card dialog" data-testid="phone-edit-review">
        <h2>{t("phoneEdit.title")}</h2>
        {message !== "" && <p role="status" data-testid="phone-edit-message">{message}</p>}
        {preview && preview.items.length === 0 && <p className="center muted">{t("phoneEdit.none")}</p>}
        {preview?.items.map((item) => (
          <section key={item.productId} data-testid="phone-edit-draft">
            <h3 dir="auto">{item.nameAr}</h3>
            {item.outcome !== "apply" && <p role="alert">{t(`phoneEdit.why.${item.outcome}`)}</p>}
            <table className="history-table admin-table">
              <tbody>
                {item.changes.map((c, index) => (
                  <tr key={index}>
                    <td>{t(`phoneEdit.field.${c.field}`)}</td>
                    <td dir="auto" className="muted">{shown(c.field, c.before)}</td>
                    <td aria-hidden="true">←</td>
                    <td dir="auto"><strong>{shown(c.field, c.after)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {item.confirmPrice && <p className="muted">{t("phoneEdit.confirmed")}</p>}
            {photos[item.productId] && (
              <img src={photos[item.productId]} alt={t("phoneEdit.newPhoto")} style={{ maxWidth: 160, maxHeight: 160 }} />
            )}
            <div className="row">
              <button className="btn" type="button" disabled={busy} onClick={() => void discard(item.productId)} data-testid="phone-edit-discard">
                {t("phoneEdit.discard")}
              </button>
            </div>
          </section>
        ))}
        <div className="row">
          <button className="btn" type="button" onClick={props.onClose} data-testid="phone-edit-close">
            {t("phoneEdit.close")}
          </button>
          <button className="btn primary" type="button" disabled={busy || ready === 0} onClick={() => void apply()} data-testid="phone-edit-apply">
            {t("phoneEdit.apply").replace("{n}", String(ready))}
          </button>
        </div>
      </div>
    </div>
  );
}
