import { useState } from 'react';

type NodeKind = 'B' | 'CMT' | 'AND' | 'OR' | 'NOT' | 'TRUE' | 'FALSE';

interface MentalNode {
  kind: NodeKind;
  text?: string;
  aboutTime?: number;
  action?: any;
  left?: MentalNode;
  right?: MentalNode;
  child?: MentalNode;
}

interface Props {
  value: string; // JSON string
  onChange: (json: string) => void;
}

function MentalConditionBuilder({ value, onChange }: Props) {
  const [mode, setMode] = useState<'visual' | 'json'>('json');
  const [root, setRoot] = useState<MentalNode>(() => {
    try {
      return JSON.parse(value || '{"kind":"TRUE"}');
    } catch {
      return { kind: 'TRUE' };
    }
  });

  const updateNode = (newRoot: MentalNode) => {
    setRoot(newRoot);
    onChange(JSON.stringify(newRoot, null, 2));
  };

  const renderNode = (node: MentalNode, path: string = 'root'): JSX.Element => {
    const nodeStyle: React.CSSProperties = {
      padding: '0.75rem',
      background: 'var(--bg-tertiary)',
      borderRadius: '0.375rem',
      border: '1px solid var(--border)',
      marginBottom: '0.5rem',
    };

    const labelStyle: React.CSSProperties = {
      fontSize: '0.75rem',
      fontWeight: 600,
      marginBottom: '0.25rem',
      textTransform: 'uppercase',
      color: 'var(--primary)',
    };

    switch (node.kind) {
      case 'B':
        return (
          <div key={path} style={nodeStyle}>
            <div style={labelStyle}>B (Belief Query)</div>
            <input
              className="input"
              type="text"
              placeholder="Belief text..."
              value={node.text || ''}
              onChange={(e) => {
                const newNode = { ...node, text: e.target.value };
                updateFromPath(path, newNode);
              }}
              style={{ width: '100%', marginBottom: '0.5rem', fontSize: '0.875rem' }}
            />
            <input
              className="input"
              type="number"
              placeholder="About time (optional)"
              value={node.aboutTime || ''}
              onChange={(e) => {
                const newNode = { ...node, aboutTime: e.target.value ? parseInt(e.target.value) : undefined };
                updateFromPath(path, newNode);
              }}
              style={{ width: '100%', fontSize: '0.875rem' }}
            />
          </div>
        );

      case 'CMT':
        return (
          <div key={path} style={nodeStyle}>
            <div style={labelStyle}>CMT (Commitment Query)</div>
            <textarea
              className="input"
              placeholder='Action JSON: {"kind": "INFORM", ...}'
              value={JSON.stringify(node.action || {}, null, 2)}
              onChange={(e) => {
                try {
                  const action = JSON.parse(e.target.value);
                  const newNode = { ...node, action };
                  updateFromPath(path, newNode);
                } catch {}
              }}
              rows={4}
              style={{ width: '100%', fontFamily: 'monospace', fontSize: '0.75rem' }}
            />
          </div>
        );

      case 'AND':
      case 'OR':
        return (
          <div key={path} style={{ ...nodeStyle, background: '#1e293b' }}>
            <div style={{ ...labelStyle, color: '#f59e0b' }}>{node.kind}</div>
            <div style={{ marginLeft: '1rem', borderLeft: '2px solid var(--border)', paddingLeft: '0.75rem' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 600, marginBottom: '0.5rem' }}>Left:</div>
              {node.left ? renderNode(node.left, `${path}.left`) : (
                <button
                  className="button secondary"
                  onClick={() => {
                    const newNode = { ...node, left: { kind: 'TRUE' } };
                    updateFromPath(path, newNode);
                  }}
                  style={{ fontSize: '0.75rem', padding: '0.25rem 0.5rem', marginBottom: '0.5rem' }}
                >
                  + Add Left
                </button>
              )}
              <div style={{ fontSize: '0.75rem', fontWeight: 600, marginBottom: '0.5rem', marginTop: '0.75rem' }}>Right:</div>
              {node.right ? renderNode(node.right, `${path}.right`) : (
                <button
                  className="button secondary"
                  onClick={() => {
                    const newNode = { ...node, right: { kind: 'TRUE' } };
                    updateFromPath(path, newNode);
                  }}
                  style={{ fontSize: '0.75rem', padding: '0.25rem 0.5rem' }}
                >
                  + Add Right
                </button>
              )}
            </div>
          </div>
        );

      case 'NOT':
        return (
          <div key={path} style={{ ...nodeStyle, background: '#1e293b' }}>
            <div style={{ ...labelStyle, color: '#ef4444' }}>NOT</div>
            <div style={{ marginLeft: '1rem', borderLeft: '2px solid var(--border)', paddingLeft: '0.75rem' }}>
              {node.child ? renderNode(node.child, `${path}.child`) : (
                <button
                  className="button secondary"
                  onClick={() => {
                    const newNode = { ...node, child: { kind: 'TRUE' } };
                    updateFromPath(path, newNode);
                  }}
                  style={{ fontSize: '0.75rem', padding: '0.25rem 0.5rem' }}
                >
                  + Add Child
                </button>
              )}
            </div>
          </div>
        );

      case 'TRUE':
      case 'FALSE':
        return (
          <div key={path} style={{ ...nodeStyle, background: node.kind === 'TRUE' ? '#10b98110' : '#ef444410' }}>
            <div style={{ ...labelStyle, color: node.kind === 'TRUE' ? '#10b981' : '#ef4444' }}>
              {node.kind}
            </div>
          </div>
        );

      default:
        return <div key={path}>Unknown node type</div>;
    }
  };

  const updateFromPath = (path: string, newNode: MentalNode) => {
    if (path === 'root') {
      updateNode(newNode);
      return;
    }

    const parts = path.split('.');
    const newRoot = JSON.parse(JSON.stringify(root)); // Deep clone
    let current: any = newRoot;

    for (let i = 1; i < parts.length - 1; i++) {
      current = current[parts[i]];
    }

    current[parts[parts.length - 1]] = newNode;
    updateNode(newRoot);
  };

  const changeNodeKind = (kind: NodeKind) => {
    const newNode: MentalNode = { kind };
    if (kind === 'B') {
      newNode.text = '';
    } else if (kind === 'CMT') {
      newNode.action = {};
    } else if (kind === 'AND' || kind === 'OR') {
      newNode.left = { kind: 'TRUE' };
      newNode.right = { kind: 'TRUE' };
    } else if (kind === 'NOT') {
      newNode.child = { kind: 'TRUE' };
    }
    updateNode(newNode);
  };

  return (
    <div>
      <div style={{ marginBottom: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            className={mode === 'visual' ? 'button' : 'button secondary'}
            onClick={() => setMode('visual')}
            style={{ fontSize: '0.75rem', padding: '0.375rem 0.75rem' }}
          >
            Visual Builder
          </button>
          <button
            className={mode === 'json' ? 'button' : 'button secondary'}
            onClick={() => setMode('json')}
            style={{ fontSize: '0.75rem', padding: '0.375rem 0.75rem' }}
          >
            JSON Editor
          </button>
        </div>

        {mode === 'visual' && (
          <select
            className="input"
            value={root.kind}
            onChange={(e) => changeNodeKind(e.target.value as NodeKind)}
            style={{ fontSize: '0.75rem', padding: '0.25rem 0.5rem' }}
          >
            <option value="TRUE">TRUE</option>
            <option value="FALSE">FALSE</option>
            <option value="B">B (Belief)</option>
            <option value="CMT">CMT (Commitment)</option>
            <option value="AND">AND</option>
            <option value="OR">OR</option>
            <option value="NOT">NOT</option>
          </select>
        )}
      </div>

      {mode === 'visual' ? (
        <div>
          {renderNode(root)}
        </div>
      ) : (
        <textarea
          className="input"
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            try {
              setRoot(JSON.parse(e.target.value));
            } catch {}
          }}
          rows={8}
          style={{ width: '100%', fontFamily: 'monospace', fontSize: '0.75rem' }}
          placeholder='{"kind": "TRUE"}'
        />
      )}

      <div style={{
        marginTop: '0.5rem',
        fontSize: '0.75rem',
        color: 'var(--text-secondary)',
      }}>
        <strong>Quick Reference:</strong> B(text) checks beliefs, CMT(action) checks commitments,
        AND/OR/NOT combine conditions, TRUE/FALSE are constants.
      </div>
    </div>
  );
}

export default MentalConditionBuilder;

