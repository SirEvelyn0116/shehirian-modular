import { useEffect, useRef, useState } from 'react';
import { apiGet, apiPost } from './api.js';
import formatDuration from './formatDuration.js';
import EditableField from './EditableField.jsx';
import RecipePagePreview from './RecipePagePreview.jsx';
import { ARRAY_FIELDS, isListPath, listOf, buildEditableFieldPaths, getFieldValue, applyCurrentEdits } from './fieldUtils.js';

// Target languages a reviewer can pick in the editable column. Arabic is
// first/default since that's where the primary work is; Armenian and French
// are both LTR (dir logic below is the only thing that branches on 'ar').
const TARGET_LANGS = [
  { code: 'ar', label: 'Arabic' },
  { code: 'hy', label: 'Armenian' },
  { code: 'fr', label: 'French' },
];
const dirFor = lang => (lang === 'ar' ? 'rtl' : 'ltr');

// Read-only replica column — the EN reference in edit mode. (Preview mode
// no longer reuses this — see RecipePagePreview.jsx, which reproduces the
// real recipe page structure/CSS instead of this stripped-down layout.)
function RecipeColumn({ recipe, lang, dir }) {
  const field = (key) => (recipe[key] && recipe[key][lang]) || '';
  const ingredients = (recipe.ingredients && recipe.ingredients[lang]) || [];
  const instructions = (recipe.instructions && recipe.instructions[lang]) || [];

  return (
    <div className="recipe-replica-column" dir={dir}>
      <h2 className="recipe-replica-title">{field('title')}</h2>
      <p className="recipe-replica-description">{field('description')}</p>
      <p className="recipe-replica-meta">
        <strong>Category:</strong> {field('recipeCategory')} &nbsp;|&nbsp;
        <strong>Cuisine:</strong> {field('recipeCuisine')} &nbsp;|&nbsp;
        <strong>Yield:</strong> {field('recipeYield')}
      </p>
      <p className="recipe-replica-meta">
        <strong>Prep:</strong> {formatDuration(recipe.prepTime, lang)} &nbsp;|&nbsp;
        <strong>Cook:</strong> {formatDuration(recipe.cookTime, lang)} &nbsp;|&nbsp;
        <strong>Total:</strong> {formatDuration(recipe.totalTime, lang)}
      </p>

      <section className="recipe-replica-section">
        <h3>Ingredients</h3>
        <ul>{ingredients.map((item, i) => <li key={i}>{item}</li>)}</ul>
      </section>

      <section className="recipe-replica-section recipe-instructions">
        <h3>Instructions</h3>
        <ol>{instructions.map((step, i) => <li key={i}>{step}</li>)}</ol>
      </section>
    </div>
  );
}

// The editable column — same layout as RecipeColumn, but every translatable
// spot is an EditableField wired to fieldStates instead of plain text. Times
// stay read-only in both columns: they're language-neutral (build spec §1),
// not part of the fieldPath grammar at all.
function EditableRecipeColumn({ recipe, lang, langLabel, dir, fieldStates, onCommit, match }) {
  const ingredients = (recipe.ingredients && recipe.ingredients[lang]) || [];
  const instructions = (recipe.instructions && recipe.instructions[lang]) || [];

  // One list section: the usual box per existing line, or, once Match
  // English has been pressed (or a whole-list change is pending), the
  // list-shaped editor. A count line and the Match English button show
  // whenever the line count differs from English.
  function list(key, Tag, items) {
    const englishItems = listOf(recipe, key, 'en');
    const state = fieldStates[key];
    if (state && state.list) {
      return (
        <MatchEnglishList
          tag={Tag}
          state={state}
          englishItems={englishItems}
          liveItems={items}
          dir={dir}
          canUndo={match.canUndo(key)}
          onItemCommit={(i, v) => match.onItemCommit(key, i, v)}
          onUndo={() => match.onUndo(key)}
        />
      );
    }
    const rejection = match.rejection(key);
    return (
      <>
        {items.length !== englishItems.length && (
          <div className="match-english-bar" dir="ltr">
            <span className="match-english-count">{countLine(key, langLabel, items.length, englishItems.length)}</span>
            <button type="button" className="match-english-btn" onClick={() => match.onMatch(key)}>Match English</button>
          </div>
        )}
        {rejection && (
          <p className="match-english-rejected" dir="ltr">
            A Match English change to this list was rejected{rejection.by ? ` by ${rejection.by}` : ''}
            {rejection.reason ? <>: <bdi>{rejection.reason}</bdi></> : '.'}
          </p>
        )}
        <Tag>{items.map((_, i) => <li key={i}>{field(`${key}[${i}]`)}</li>)}</Tag>
      </>
    );
  }

  function field(fieldPath) {
    const state = fieldStates[fieldPath];
    if (!state) return null;
    return (
      <EditableField
        value={state.value}
        status={state.status}
        rejection={state.rejection}
        dir={dir}
        onCommit={newValue => onCommit(fieldPath, newValue)}
      />
    );
  }

  return (
    <div className="recipe-replica-column" dir={dir}>
      <h2 className="recipe-replica-title">{field('title')}</h2>
      <p className="recipe-replica-description">{field('description')}</p>
      <p className="recipe-replica-meta">
        <strong>Category:</strong> {field('recipeCategory')} &nbsp;|&nbsp;
        <strong>Cuisine:</strong> {field('recipeCuisine')} &nbsp;|&nbsp;
        <strong>Yield:</strong> {field('recipeYield')}
      </p>
      <p className="recipe-replica-meta">
        <strong>Prep:</strong> {formatDuration(recipe.prepTime, lang)} &nbsp;|&nbsp;
        <strong>Cook:</strong> {formatDuration(recipe.cookTime, lang)} &nbsp;|&nbsp;
        <strong>Total:</strong> {formatDuration(recipe.totalTime, lang)}
      </p>

      <section className="recipe-replica-section recipe-ingredients-section">
        <h3>Ingredients</h3>
        {list('ingredients', 'ul', ingredients)}
      </section>

      <section className="recipe-replica-section recipe-instructions">
        <h3>Instructions</h3>
        {list('instructions', 'ol', instructions)}
      </section>
    </div>
  );
}

// How a list's length compares with English, shown above a list that
// differs: "French has 3 ingredients, English has 27."
const LIST_NOUNS = { ingredients: ['ingredient', 'ingredients'], instructions: ['step', 'steps'] };
function countLine(key, langLabel, count, englishCount) {
  const [one, many] = LIST_NOUNS[key];
  return `${langLabel} has ${count} ${count === 1 ? one : many}, English has ${englishCount}.`;
}

// A list in "Match English" mode: one box per English line, the lines that
// will be removed (past the English count), and the lines as they are live
// now, for reference while moving text between boxes. Approved as one
// whole-list change (build spec §1).
function MatchEnglishList({ tag, state, englishItems, liveItems, dir, canUndo, onItemCommit, onUndo }) {
  const listEl = (className, children) =>
    tag === 'ol' ? <ol className={className}>{children}</ol> : <ul className={className}>{children}</ul>;
  return (
    <>
      {listEl('match-english-list', state.value.map((item, i) => (
          <li key={i}>
            <EditableField value={item} status={state.status} dir={dir} onCommit={v => onItemCommit(i, v)} />
            {englishItems[i] !== undefined && <span className="match-english-ref" dir="ltr">EN: {englishItems[i]}</span>}
          </li>
        )))}
      {state.removed.length > 0 && (
        <div className="match-english-removed" dir="ltr">
          <p>These lines will be removed when this change is approved:</p>
          <ul>{state.removed.map((item, i) => <li key={i}><s><bdi dir={dir}>{item}</bdi></s></li>)}</ul>
        </div>
      )}
      {liveItems.length > 0 && (
        <details className="match-english-old" dir="ltr">
          <summary>Lines as they are now ({liveItems.length})</summary>
          {listEl(undefined, liveItems.map((item, i) => <li key={i}><bdi dir={dir}>{item}</bdi></li>))}
        </details>
      )}
      {canUndo && (
        <button type="button" className="match-english-undo" onClick={onUndo}>Undo Match English</button>
      )}
    </>
  );
}

export default function RecipeReplica({ slug, onBack, initialLang, onLangChange }) {
  // Language to open on: a deep link's ?lang= if it names a target language,
  // otherwise Arabic. Read through a ref in the load effect below so a lang
  // switch (which updates the URL, and so initialLang) doesn't refetch.
  const startLang = TARGET_LANGS.some(l => l.code === initialLang) ? initialLang : 'ar';
  const startLangRef = useRef(startLang);
  startLangRef.current = startLang;
  const [recipe, setRecipe] = useState(null);
  const [myEdits, setMyEdits] = useState([]);
  const [fieldStates, setFieldStates] = useState({});
  const [lang, setLang] = useState(startLang);
  const [error, setError] = useState(null);
  const [viewMode, setViewMode] = useState('edit'); // 'edit' | 'preview'
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  // Match English, before saving: the item boxes a list had, kept so Undo
  // can put them back. Keyed by list ('ingredients' | 'instructions').
  const [listStash, setListStash] = useState({});

  useEffect(() => {
    setRecipe(null);
    setMyEdits([]);
    setFieldStates({});
    setLang(startLangRef.current);
    setError(null);
    setViewMode('edit');
    setSaveError(null);

    Promise.all([
      apiGet(`/api/recipes/${encodeURIComponent(slug)}`),
      apiGet('/api/edits/mine'),
    ]).then(([fetchedRecipe, edits]) => {
      setRecipe(fetchedRecipe);
      setMyEdits(edits);
    }).catch(err => setError(err.message));
  }, [slug]);

  // myEdits read via ref (not as an effect dependency below) so that
  // syncing it after a save — see handleSave — doesn't itself retrigger the
  // rebuild and clobber any other field still sitting 'dirty' from a failed
  // save in the same batch.
  const myEditsRef = useRef(myEdits);
  useEffect(() => { myEditsRef.current = myEdits; }, [myEdits]);

  // Rebuilds fieldStates for whichever language is currently selected — on
  // the initial recipe load and on every lang switch. Only one language's
  // fieldStates exist in memory at a time by design (see confirmLeaveIfDirty
  // below): switching languages always starts from a clean/pending baseline,
  // never from a previous language's in-progress edits.
  useEffect(() => {
    if (!recipe) return;
    const initial = {};
    buildEditableFieldPaths(recipe, lang).forEach(fieldPath => {
      // One edits row per field (unique key), so it's either the caller's
      // pending edit or a rejected one (anyone's — see edits-mine.js).
      const existing = myEditsRef.current.find(e => e.recipe_slug === slug && e.lang === lang && e.field_path === fieldPath);
      if (existing && existing.status !== 'rejected') {
        initial[fieldPath] = { value: existing.new_value, status: 'pending' };
      } else {
        initial[fieldPath] = {
          value: getFieldValue(recipe, fieldPath, lang),
          status: 'clean',
          rejection: existing
            ? { value: existing.new_value, reason: existing.reject_reason, by: existing.resolved_by }
            : null,
        };
      }
    });
    // A pending whole-list change replaces that list's item boxes.
    ARRAY_FIELDS.forEach(key => {
      const listEdit = myEditsRef.current.find(e => e.recipe_slug === slug && e.lang === lang && e.field_path === key && e.status !== 'rejected');
      if (!listEdit) return;
      Object.keys(initial).filter(fp => fp.startsWith(`${key}[`)).forEach(fp => { delete initial[fp]; });
      const value = JSON.parse(listEdit.new_value);
      initial[key] = { value, status: 'pending', list: true, removed: listOf(recipe, key, lang).slice(value.length) };
    });
    setFieldStates(initial);
    setListStash({});
  }, [recipe, lang, slug]);

  const dir = dirFor(lang);
  const hasDirty = Object.values(fieldStates).some(s => s.status === 'dirty');
  const pendingCount = Object.values(fieldStates).filter(s => s.status === 'pending').length;
  const rejectedCount = Object.values(fieldStates).filter(s => s.rejection && s.status !== 'pending').length;

  // Shared unsaved-changes guard — same check/prompt used for in-app "Back"
  // and, now, for switching the editable column's language. Only one
  // language's fieldStates ever exist in memory at a time (rebuilt on
  // switch, see above), so a dirty guard here is the only thing standing
  // between an in-progress edit and silently losing it.
  function confirmLeaveIfDirty() {
    return !hasDirty || window.confirm('You have unsaved changes. Leave anyway?');
  }

  function handleLangChange(newLang) {
    if (newLang === lang) return;
    if (!confirmLeaveIfDirty()) return;
    setLang(newLang);
    if (onLangChange) onLangChange(newLang);
  }

  // Browser-level nav/close/reload guard. In-app "Back" is guarded
  // separately in handleBack, since this event doesn't fire for that.
  useEffect(() => {
    function handler(e) {
      if (hasDirty) { e.preventDefault(); e.returnValue = ''; }
    }
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [hasDirty]);

  function handleFieldCommit(fieldPath, newValue) {
    setFieldStates(prev => {
      const current = prev[fieldPath];
      if (!current || current.value === newValue) return prev; // no-op edit, don't mark dirty
      return { ...prev, [fieldPath]: { ...current, value: newValue, status: 'dirty' } };
    });
  }

  // Match English: reshape this list to the English length. Lines already
  // there (including unsaved and pending edits to them) keep their place,
  // missing ones become empty boxes, and lines past the English count are
  // marked for removal. Saved as one whole-list change.
  function handleMatch(key) {
    const englishCount = listOf(recipe, key, 'en').length;
    const itemPaths = Object.keys(fieldStates)
      .filter(fp => fp.startsWith(`${key}[`))
      .sort((a, b) => Number(a.slice(key.length + 1, -1)) - Number(b.slice(key.length + 1, -1)));
    const current = itemPaths.map(fp => fieldStates[fp].value);
    const value = Array.from({ length: englishCount }, (_, i) => (i < current.length ? current[i] : ''));
    const stash = {};
    itemPaths.forEach(fp => { stash[fp] = fieldStates[fp]; });
    setListStash(prev => ({ ...prev, [key]: stash }));
    setFieldStates(prev => {
      const next = { ...prev };
      itemPaths.forEach(fp => { delete next[fp]; });
      next[key] = { value, status: 'dirty', list: true, removed: current.slice(englishCount) };
      return next;
    });
  }

  function handleMatchUndo(key) {
    const stash = listStash[key];
    if (!stash) return;
    setFieldStates(prev => {
      const next = { ...prev, ...stash };
      delete next[key];
      return next;
    });
    setListStash(prev => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function handleListItemCommit(key, index, newValue) {
    setFieldStates(prev => {
      const current = prev[key];
      if (!current || current.value[index] === newValue) return prev;
      const value = [...current.value];
      value[index] = newValue;
      return { ...prev, [key]: { ...current, value, status: 'dirty' } };
    });
  }

  function listRejection(key) {
    const rejected = myEdits.find(e => e.recipe_slug === slug && e.lang === lang && e.field_path === key && e.status === 'rejected');
    return rejected ? { reason: rejected.reject_reason, by: rejected.resolved_by } : null;
  }

  function handleBack() {
    if (!confirmLeaveIfDirty()) return;
    onBack();
  }

  async function handleSave() {
    const dirtyPaths = Object.entries(fieldStates).filter(([, s]) => s.status === 'dirty').map(([fp]) => fp);
    if (dirtyPaths.length === 0) return;

    setSaving(true);
    setSaveError(null);

    // A whole-list change goes to the API as JSON, with the English list and
    // the live list as they are now (the conflict guard compares the latter).
    const asSent = (fieldPath, value) => (isListPath(fieldPath) ? JSON.stringify(value || []) : value);
    const results = await Promise.allSettled(dirtyPaths.map(fieldPath =>
      apiPost('/api/edits', {
        recipeSlug: slug,
        lang,
        fieldPath,
        refValue: asSent(fieldPath, getFieldValue(recipe, fieldPath, 'en')),
        oldValue: asSent(fieldPath, getFieldValue(recipe, fieldPath, lang)),
        newValue: asSent(fieldPath, fieldStates[fieldPath].value),
      }).then(edit => ({ fieldPath, edit }))
    ));

    setFieldStates(prev => {
      const next = { ...prev };
      results.forEach((r) => {
        if (r.status === 'fulfilled') {
          const { fieldPath, edit } = r.value;
          // Saved = a fresh submission, so the old rejection note goes.
          const value = isListPath(fieldPath) ? JSON.parse(edit.new_value) : edit.new_value;
          next[fieldPath] = { ...next[fieldPath], status: 'pending', value, rejection: null };
        }
        // rejected -> leave as 'dirty', nothing lost, retry via Save again
      });
      return next;
    });

    // Keep myEdits in sync so a later switch back to this language rebuilds
    // fieldStates from up-to-date pending values instead of the stale list
    // fetched at recipe-load time.
    const savedEdits = results.filter(r => r.status === 'fulfilled').map(r => r.value.edit);
    const savedLists = savedEdits.filter(e => isListPath(e.field_path)).map(e => e.field_path);
    if (savedLists.length > 0) {
      // Saved: Undo no longer applies, and the server has dropped this
      // list's item edits (folded into the list), so drop them here too.
      setListStash(prev => {
        const next = { ...prev };
        savedLists.forEach(key => { delete next[key]; });
        return next;
      });
    }
    if (savedEdits.length > 0) {
      setMyEdits(prev => {
        const next = prev.filter(e => !(e.recipe_slug === slug && e.lang === lang && savedLists.some(key => e.field_path.startsWith(`${key}[`))));
        savedEdits.forEach(edit => {
          const i = next.findIndex(e => e.recipe_slug === edit.recipe_slug && e.lang === edit.lang && e.field_path === edit.field_path);
          if (i >= 0) next[i] = edit; else next.push(edit);
        });
        return next;
      });
    }

    const failCount = results.filter(r => r.status === 'rejected').length;
    setSaveError(failCount > 0 ? `${failCount} field${failCount === 1 ? '' : 's'} failed to save — still marked unsaved, try Save again.` : null);
    setSaving(false);
  }

  return (
    <div className="recipe-replica">
      <button className="recipe-replica-back" onClick={handleBack}>&larr; Back to recipes</button>

      {error && <div className="recipes-error">Couldn't load recipe: {error}</div>}
      {!error && !recipe && <div className="recipes-loading">Loading recipe…</div>}

      {recipe && (
        <>
          <div className="recipe-replica-toolbar">
            <div className="view-tabs recipe-replica-modes">
              <button className={`view-tab ${viewMode === 'edit' ? 'active' : ''}`} onClick={() => setViewMode('edit')}>Edit</button>
              <button className={`view-tab ${viewMode === 'preview' ? 'active' : ''}`} onClick={() => setViewMode('preview')}>Preview</button>
            </div>
            <div className="recipe-replica-status">
              {rejectedCount > 0 && (
                <span className="rejected-count-badge" title="Fields with a rejected submission — see the note under each one">
                  {rejectedCount} rejected
                </span>
              )}
              <span className="pending-count-badge">{pendingCount} pending edit{pendingCount === 1 ? '' : 's'}</span>
              {viewMode === 'edit' && (
                <button className="recipe-save-btn" onClick={handleSave} disabled={!hasDirty || saving}>
                  {saving ? 'Saving…' : 'Save'}
                </button>
              )}
            </div>
          </div>

          {saveError && <div className="recipes-error recipe-save-error">{saveError}</div>}

          {viewMode === 'edit' ? (
            <div className="recipe-replica-columns">
              <RecipeColumn recipe={recipe} lang="en" dir="ltr" />
              <div className="recipe-replica-column-wrap">
                <div className="view-tabs recipe-replica-lang-tabs">
                  {TARGET_LANGS.map(({ code, label }) => (
                    <button
                      key={code}
                      className={`view-tab ${lang === code ? 'active' : ''}`}
                      onClick={() => handleLangChange(code)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <EditableRecipeColumn
                  recipe={recipe}
                  lang={lang}
                  langLabel={TARGET_LANGS.find(l => l.code === lang).label}
                  dir={dir}
                  fieldStates={fieldStates}
                  onCommit={handleFieldCommit}
                  match={{
                    onMatch: handleMatch,
                    onUndo: handleMatchUndo,
                    onItemCommit: handleListItemCommit,
                    canUndo: key => !!listStash[key],
                    rejection: listRejection,
                  }}
                />
              </div>
            </div>
          ) : (
            <div className="recipe-replica-preview">
              <RecipePagePreview recipe={applyCurrentEdits(recipe, fieldStates, lang)} lang={lang} dir={dir} />
            </div>
          )}
        </>
      )}
    </div>
  );
}
