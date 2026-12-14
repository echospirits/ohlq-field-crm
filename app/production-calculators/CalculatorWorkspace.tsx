'use client';

import { useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { calculatorId, calculators, defaultUnit, evaluateCalculator, fieldsFor, groups, valueOf,
  type CalculatorId, type Draft } from '../../lib/spirits/calculators';
import { volumeFactors } from '../../lib/spirits/calculations';
import { NavigationIcon } from '../components/NavigationIcon';

const empty: Draft = {};
function format(value: number, digits: number) {
  // Tiny nonzero conversions must not masquerade as zero.
  if (value !== 0 && (Math.abs(value) < 10 ** -digits || Math.abs(value) >= 1e12)) return value.toExponential(5);
  return value.toLocaleString('en-US', { maximumFractionDigits: digits });
}

function UnitSelect({ label, units, value, change }: {
  label: string; units: Record<string, number>; value: string; change: (unit: string) => void;
}) {
  return <select aria-label={label + ' unit'} value={value} onChange={event => change(event.target.value)}>
    {Object.keys(units).map(unit => <option key={unit}>{unit}</option>)}
  </select>;
}

function ToolMenu({ active }: { active: CalculatorId }) {
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  function close() {
    setExpanded(false);
    trigger.current?.focus();
  }
  return <div className="spirit-menu" onKeyDown={event => { if (event.key === 'Escape' && expanded) close(); }}>
    <button type="button" className="secondary spirit-picker" ref={trigger} aria-expanded={expanded}
      aria-label={expanded ? 'Close calculator menu' : 'Change calculator, ' + calculators[active].name}
      aria-controls="spirit-tools" onClick={() => setExpanded(!expanded)}>
      <NavigationIcon name="production-calculators" />
      {expanded ? 'Choose a calculator' : calculators[active].name}
      <NavigationIcon name="down" />
    </button>
    <nav aria-label="Spirits calculators" id="spirit-tools" className={expanded ? 'is-open' : undefined}>
      {groups.map(group => <div key={group.title}>
        <h2>{group.title}</h2>
        {group.tools.map(id => <a key={id} href={'?tool=' + id} aria-current={id === active ? 'page' : undefined}
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
            event.preventDefault();
            if (id !== active) window.history.pushState(null, '', event.currentTarget.href);
            if (expanded) close();
          }}>
          {calculators[id].name}
        </a>)}
      </div>)}
    </nav>
  </div>;
}

export function CalculatorWorkspace() {
  const id = calculatorId(useSearchParams().get('tool'));
  const [drafts, setDrafts] = useState<Partial<Record<CalculatorId, Draft>>>({});
  const draft = drafts[id] ?? empty;
  const tool = calculators[id];
  const fields = fieldsFor(id);
  const { results, missing, field: invalid, error } = evaluateCalculator(id, draft);
  const brix = draft.scale === 'Brix';

  function change(key: string, value: string) {
    setDrafts(previous => ({ ...previous, [id]: { ...previous[id], [key]: value } }));
  }

  function selectScale(scale: string) {
    const previous = draft.scale ?? 'SG';
    if (previous === scale) return;
    // Keep separate measurements so the same numbers never change meaning.
    const updated = { ...draft, scale, [previous + 'Start']: draft.start ?? '', [previous + 'End']: draft.end ?? '',
      start: draft[scale + 'Start'] ?? '', end: draft[scale + 'End'] ?? '' };
    setDrafts(all => ({ ...all, abv: updated }));
  }

  return <div className="spirits-workspace">
    <ToolMenu active={id} />
    <section className="spirit-sheet" aria-labelledby="spirit-title" key={id}>
      <div className="spirit-heading">
        <div>
          <h2 id="spirit-title">{tool.name}</h2>
          <p>{tool.note}</p>
        </div>
        <button type="button" className="link-button" disabled={!Object.keys(draft).length} title="Reset this calculator"
          onClick={() => setDrafts(previous => ({ ...previous, [id]: empty }))}>Reset</button>
      </div>
      <div className="spirit-bench">
        <div className="spirit-inputs">
          {id === 'abv' && <div className="spirit-scale" role="group" aria-label="Reading scale">
            {['SG', 'Brix'].map(scale => <button type="button" className="secondary" key={scale}
              aria-pressed={(draft.scale ?? 'SG') === scale} onClick={() => selectScale(scale)}>
              {scale === 'SG' ? 'Specific gravity' : '°Brix'}
            </button>)}
          </div>}
          {fields.map(f => {
            const inputId = 'spirit-' + f.id;
            const showError = invalid === f.id;
            return <div key={f.id} className="spirit-field">
              <label htmlFor={inputId}>{f.label}</label>
              <div className="spirit-measure">
                <input id={inputId} type="text" autoComplete="off" spellCheck={false}
                  inputMode={f.rule === 'count' ? 'numeric' : 'decimal'} required
                  placeholder={'e.g. ' + (brix ? f.id === 'start' ? '20' : '5' : f.id === 'size' && draft.sizeUnit === 'L' ? '0.75' : f.example)}
                  aria-invalid={showError} aria-describedby={showError ? 'spirit-error' : undefined}
                  value={valueOf(f, draft)} onChange={event => change(f.id, event.target.value)} />
                {f.units && <UnitSelect label={f.label} units={f.units}
                  value={draft[f.id + 'Unit'] ?? defaultUnit(f)} change={unit => change(f.id + 'Unit', unit)} />}
              </div>
              {showError && <span role="alert" className="spirit-error" id="spirit-error">{error}</span>}
            </div>;
          })}
          {id === 'convert' && <div className="spirit-field">
            <label>Convert to<UnitSelect label="Converted volume" units={volumeFactors}
              value={draft.convertTo ?? 'L'} change={unit => change('convertTo', unit)} /></label>
          </div>}
        </div>
        <div className="spirit-output" aria-label="Results" role="region">
          <h3>Result</h3>
          <div aria-live="polite" aria-atomic="true">
            {results ? <dl>{results.map(r => {
              const key = 'output-' + r.label;
              const unit = (id === 'convert' ? draft.convertTo : draft[key]) ?? r.unit;
              const value = r.value / (r.units?.[unit] ?? 1);
              return <div key={r.label}>
                <dt>{r.label}</dt>
                <dd><strong>{format(value, r.digits)}</strong>
                  {r.units && id !== 'convert'
                    ? <UnitSelect label={r.label} units={r.units} value={unit} change={unit => change(key, unit)} />
                    : <span>{unit}</span>}
                </dd>
              </div>;
            })}</dl> : error && !invalid ? <p className="spirit-error">{error}</p>
              : <p>{invalid ? 'Check the highlighted field.' : 'Enter ' + missing?.toLowerCase() + ' to continue.'}</p>}
          </div>
        </div>
      </div>
      <details className="spirit-method">
        <summary>How this is calculated</summary>
        <p>{tool.method}</p>
        <p>Planning estimates only. Entries stay on this page and clear on reload.</p>
      </details>
    </section>
  </div>;
}
