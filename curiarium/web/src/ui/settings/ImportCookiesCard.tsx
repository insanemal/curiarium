import Button from "../primitives/Button";
import Panel from "../primitives/Panel";
import SectionLabel from "../primitives/SectionLabel";

type Props = {
  label: string;
  summary: string;
  description: string;
  placeholder: string;
  draft: string;
  editing: boolean;
  setDraft: (value: string) => void;
  setEditing: (value: boolean) => void;
  onSave: (draft: string) => void;
};

export default function ImportCookiesCard({
  label,
  summary,
  description,
  placeholder,
  draft,
  editing,
  setDraft,
  setEditing,
  onSave,
}: Props) {
  return (
    <Panel>
      <div>
        <div className="text-lg font-semibold">{label}</div>
        <p className="text-sm opacity-70">{summary}</p>
      </div>
      <p className="text-xs opacity-70">{description}</p>
      <div className="flex items-center justify-between gap-3">
        <label>
          <SectionLabel>Session cookie (rate-limit workaround)</SectionLabel>
        </label>
        {editing ? (
          <Button
            size="sm"
            onClick={() => {
              onSave(draft);
              setEditing(false);
            }}
          >
            Save
          </Button>
        ) : (
          <Button size="sm" onClick={() => setEditing(true)}>
            Edit
          </Button>
        )}
      </div>
      <textarea
        rows={4}
        value={draft}
        onChange={e => setDraft(e.target.value)}
        placeholder={placeholder}
        readOnly={!editing}
        className={`px-3 py-2 rounded-md border border-panel-strong bg-panel-soft text-sm ${
          editing ? "" : "opacity-70"
        }`}
      />
    </Panel>
  );
}
