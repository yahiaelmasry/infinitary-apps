import * as m from "@shared/i18n/messages.generated";
import { useState } from "react";
import { Button, Input } from "../design";

/** The row id This computer's row draws under, and what a rename of it sends. */
export const THIS_ROW = "this-mac";
const THIS_TARGET = "this";

/**
 * Rename's one question, in place of the row (design skill
 * `components/devices/DevicesTab`, "Rename"; docs/devices.md, "A name the
 * person chooses"): the name every place shows, which an empty field sends
 * back to the device's own. Enter saves; Escape, which the inspector
 * answers, and Cancel close it with nothing saved. A refusal stays under the
 * field with what was typed.
 */
export function RenameQuestion({
  row,
  ownName,
  shown,
  onClose,
}: {
  /** A device's id, or `THIS_ROW` for the first mate's own computer. */
  row: string;
  /** Its own name, which the question asks about and an empty field goes back to. */
  ownName: string;
  /** The name it shows now: the chosen one, or its own. */
  shown: string;
  onClose: (saved: boolean) => void;
}) {
  const [name, setName] = useState(shown);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const typed = name.trim();
  const unchanged = typed === shown;
  const id = `device-rename-${row}`;
  return (
    <form
      className="fm-devices-aside"
      data-device-renaming={row}
      onSubmit={(event) => {
        event.preventDefault();
        if (unchanged || saving) return;
        setSaving(true);
        setRefusal(null);
        window.infinitary.devices
          .rename(row === THIS_ROW ? THIS_TARGET : row, typed === "" ? null : typed)
          .then(
            () => onClose(true),
            (caught: unknown) => {
              setSaving(false);
              setRefusal(caught instanceof Error ? caught.message : m.settingsSaveFailed());
            },
          );
      }}
    >
      <label className="fm-devices-question" htmlFor={id}>
        {m.settingsDevicesRenameAsk({ device: ownName })}
      </label>
      <div className="fm-devices-aside-say">{m.settingsDevicesRenameSay()}</div>
      <div className="fm-devices-aside-say">{m.settingsDevicesRenameOwn({ device: ownName })}</div>
      <div className="fm-devices-aside-actions">
        <Input
          id={id}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          maxLength={64}
          value={name}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => {
            setName(event.target.value);
            setRefusal(null);
          }}
          style={{ flex: 1, minWidth: 220, width: "auto" }}
        />
        <Button type="submit" size="sm" disabled={unchanged} pending={saving}>
          {m.settingsDevicesRenameSave()}
        </Button>
        <Button variant="ghost" size="sm" type="button" onClick={() => onClose(false)}>
          {m.settingsDevicesCancel()}
        </Button>
      </div>
      {refusal && (
        <div
          className="fm-devices-aside-say"
          data-tone="warn"
          role="alert"
          data-device-rename-refusal=""
        >
          {refusal}
        </div>
      )}
    </form>
  );
}
