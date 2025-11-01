import { useState } from 'react';
import { api } from '../../api/client';
import MentalConditionBuilder from '../MentalConditionBuilder';

type ActionKind = 'INFORM' | 'REQUEST' | 'UNREQUEST' | 'REFRAIN' | 'DO' | 'IF';

function ActionComposer() {
  const [agentId, setAgentId] = useState('assistant');
  const [actionKind, setActionKind] = useState<ActionKind>('INFORM');
  
  // INFORM/REQUEST fields
  const [to, setTo] = useState('user');
  const [factText, setFactText] = useState('');
  const [aboutTime, setAboutTime] = useState('');
  
  // DO fields
  const [capabilityName, setCapabilityName] = useState('respond');
  const [capArgs, setCapArgs] = useState('{}');
  
  // IF fields
  const [condition, setCondition] = useState('');
  const [thenAction, setThenAction] = useState('');
  
  // Dry-run results
  const [dryRunning, setDryRunning] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<any>(null);
  
  const buildAction = (): any => {
    const t = actionKind === 'DO' ? 'now' : (aboutTime ? parseInt(aboutTime) : 'now');
    
    switch (actionKind) {
      case 'INFORM':
        return {
          kind: 'INFORM',
          t,
          to,
          aboutTime: aboutTime ? parseInt(aboutTime) : undefined,
          factText,
        };
      
      case 'REQUEST':
        // REQUEST should have nested action, not factText!
        try {
          const nestedAction = JSON.parse(thenAction || '{"kind":"DO","name":"respond"}');
          return {
            kind: 'REQUEST',
            t,
            to,
            action: nestedAction,
          };
        } catch {
          return { kind: 'REQUEST', t, to, action: { kind: 'DO', name: 'respond' } };
        }
      
      case 'UNREQUEST':
        // UNREQUEST should have nested action, not factText!
        try {
          const nestedAction = JSON.parse(thenAction || '{"kind":"DO","name":"respond"}');
          return {
            kind: 'UNREQUEST',
            t,
            to,
            action: nestedAction,
          };
        } catch {
          return { kind: 'UNREQUEST', t, to, action: { kind: 'DO', name: 'respond' } };
        }
      
      case 'REFRAIN':
        // For demo: parse thenAction as JSON
        try {
          const innerAction = JSON.parse(thenAction || '{}');
          return {
            kind: 'REFRAIN',
            t,
            action: innerAction,
          };
        } catch {
          return { kind: 'REFRAIN', t, action: {} };
        }
      
      case 'DO':
        let args = {};
        try {
          args = JSON.parse(capArgs);
        } catch {
          args = {};
        }
        return {
          kind: 'DO',
          t,
          name: capabilityName,
          args,
        };
      
      case 'IF':
        // Parse condition as mental tree (simplified JSON)
        let cond: any;
        try {
          cond = JSON.parse(condition || '{"kind":"TRUE"}');
        } catch {
          cond = { kind: 'TRUE' };
        }
        
        let thenAct: any;
        try {
          thenAct = JSON.parse(thenAction || '{}');
        } catch {
          thenAct = {};
        }
        
        return {
          kind: 'IF',
          t,
          cond,
          action: thenAct,
        };
      
      default:
        return {};
    }
  };
  
  const handleDryRun = async () => {
    setDryRunning(true);
    setDryRunResult(null);
    try {
      const action = buildAction();
      const result = await api.dryRun.check({ agentId, action });
      setDryRunResult(result);
    } catch (err) {
      setDryRunResult({
        wouldCommit: false,
        reason: `Error: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setDryRunning(false);
    }
  };
  
  const action = buildAction();
  
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Agent Selection */}
      <div>
        <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem', fontWeight: 500 }}>
          Agent ID
        </label>
        <input
          className="input"
          type="text"
          value={agentId}
          onChange={(e) => setAgentId(e.target.value)}
          placeholder="assistant"
          style={{ width: '100%' }}
        />
      </div>
      
      {/* Action Kind Selector */}
      <div>
        <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem', fontWeight: 500 }}>
          Action Type
        </label>
        <select
          className="input"
          value={actionKind}
          onChange={(e) => setActionKind(e.target.value as ActionKind)}
          style={{ width: '100%' }}
        >
          <option value="INFORM">INFORM (tell agent a fact)</option>
          <option value="REQUEST">REQUEST (request agent to do something)</option>
          <option value="UNREQUEST">UNREQUEST (cancel a previous request)</option>
          <option value="REFRAIN">REFRAIN (prevent an action)</option>
          <option value="DO">DO (invoke capability)</option>
          <option value="IF">IF (conditional action)</option>
        </select>
      </div>
      
      {/* Conditional Field Rendering */}
      {actionKind === 'INFORM' && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
            <div>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
                To (recipient)
              </label>
              <input
                className="input"
                type="text"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                style={{ width: '100%' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
                About Time (optional, unix seconds)
              </label>
              <input
                className="input"
                type="number"
                value={aboutTime}
                onChange={(e) => setAboutTime(e.target.value)}
                placeholder="leave empty for 'now'"
                style={{ width: '100%' }}
              />
            </div>
          </div>
          
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
              Fact Text
            </label>
            <textarea
              className="input"
              value={factText}
              onChange={(e) => setFactText(e.target.value)}
              rows={3}
              placeholder="The fact content..."
              style={{ width: '100%', resize: 'vertical' }}
            />
          </div>
        </>
      )}

      {(actionKind === 'REQUEST' || actionKind === 'UNREQUEST') && (
        <>
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
              To (recipient)
            </label>
            <input
              className="input"
              type="text"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              style={{ width: '100%' }}
            />
          </div>
          
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
              Action (JSON) - the action being requested/unrequested
            </label>
            <textarea
              className="input"
              value={thenAction}
              onChange={(e) => setThenAction(e.target.value)}
              rows={4}
              placeholder='{"kind": "DO", "name": "respond", "args": {...}}'
              style={{ width: '100%', resize: 'vertical', fontFamily: 'monospace' }}
            />
            <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
              {actionKind === 'REQUEST' ? 'The action you are requesting the agent to perform' : 'The action you are canceling a previous request for'}
            </div>
          </div>
        </>
      )}
      
      {actionKind === 'DO' && (
        <>
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
              Capability Name
            </label>
            <input
              className="input"
              type="text"
              value={capabilityName}
              onChange={(e) => setCapabilityName(e.target.value)}
              placeholder="respond"
              style={{ width: '100%' }}
            />
          </div>
          
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
              Arguments (JSON)
            </label>
            <textarea
              className="input"
              value={capArgs}
              onChange={(e) => setCapArgs(e.target.value)}
              rows={3}
              placeholder='{"to": "user", "text": "..."}'
              style={{ width: '100%', resize: 'vertical', fontFamily: 'monospace' }}
            />
          </div>
        </>
      )}
      
      {actionKind === 'REFRAIN' && (
        <div>
          <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
            Action to Prevent (JSON)
          </label>
          <textarea
            className="input"
            value={thenAction}
            onChange={(e) => setThenAction(e.target.value)}
            rows={4}
            placeholder='{"kind": "INFORM", "to": "user", "factText": "..."}'
            style={{ width: '100%', resize: 'vertical', fontFamily: 'monospace' }}
          />
        </div>
      )}
      
      {actionKind === 'IF' && (
        <>
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
              Condition (Mental Tree)
            </label>
            <MentalConditionBuilder
              value={condition || '{"kind":"TRUE"}'}
              onChange={(json) => setCondition(json)}
            />
          </div>
          
          <div>
            <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
              Then Action (JSON)
            </label>
            <textarea
              className="input"
              value={thenAction}
              onChange={(e) => setThenAction(e.target.value)}
              rows={4}
              placeholder='{"kind": "INFORM", "to": "user", "factText": "..."}'
              style={{ width: '100%', resize: 'vertical', fontFamily: 'monospace' }}
            />
          </div>
        </>
      )}
      
      {/* Preview */}
      <div>
        <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem', fontWeight: 500 }}>
          Preview (Normalized Action)
        </label>
        <pre style={{
          padding: '1rem',
          background: '#1e293b',
          borderRadius: '0.375rem',
          fontSize: '0.875rem',
          overflow: 'auto',
          color: '#94a3b8',
        }}>
          {JSON.stringify(action, null, 2)}
        </pre>
      </div>
      
      {/* Dry-Run Button */}
      <button
        className="button"
        onClick={handleDryRun}
        disabled={dryRunning}
      >
        {dryRunning ? 'Checking...' : 'Dry-Run (Check Commit Decision)'}
      </button>
      
      {/* Dry-Run Result */}
      {dryRunResult && (
        <div style={{
          padding: '1rem',
          borderRadius: '0.375rem',
          background: dryRunResult.wouldCommit ? '#10b98120' : '#ef444420',
          border: `1px solid ${dryRunResult.wouldCommit ? '#10b981' : '#ef4444'}`,
        }}>
          <div style={{
            fontWeight: 600,
            marginBottom: '0.5rem',
            color: dryRunResult.wouldCommit ? '#10b981' : '#ef4444',
          }}>
            {dryRunResult.wouldCommit ? '✓ Would Commit' : '✗ Would Not Commit'}
          </div>
          
          <div style={{ fontSize: '0.875rem', color: 'var(--text-primary)', marginBottom: '0.75rem' }}>
            {dryRunResult.reason}
          </div>
          
          {dryRunResult.actionHash && (
            <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', fontFamily: 'monospace' }}>
              actionHash: {dryRunResult.actionHash}
            </div>
          )}
          
          {dryRunResult.capableResult && (
            <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.5rem' }}>
              Capability precondition result: {dryRunResult.capableResult}
            </div>
          )}
          
          {dryRunResult.conflicts && dryRunResult.conflicts.length > 0 && (
            <div style={{ marginTop: '0.75rem' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 500, marginBottom: '0.25rem' }}>
                Conflicting Commitments:
              </div>
              <pre style={{
                fontSize: '0.75rem',
                background: '#0f172a',
                padding: '0.5rem',
                borderRadius: '0.25rem',
                overflow: 'auto',
                maxHeight: '200px',
              }}>
                {JSON.stringify(dryRunResult.conflicts, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
      
      <div style={{
        padding: '0.75rem',
        background: '#1e293b',
        borderRadius: '0.375rem',
        fontSize: '0.75rem',
        color: 'var(--text-secondary)',
      }}>
        <strong>Note:</strong> Dry-run checks capability preconditions, REFRAIN conflicts, and CMT conditions 
        without actually persisting the commitment. This matches runtime decisions 1:1.
      </div>
    </div>
  );
}

export default ActionComposer;

