import { useState } from 'react';
import Editor from '@monaco-editor/react';
import { api } from '../../api/client';

interface ProgramTabProps {
  agentId: string;
  programSource: string | null;
}

function ProgramTab({ agentId, programSource }: ProgramTabProps) {
  const [code, setCode] = useState(programSource || '');
  const [installing, setInstalling] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const handleInstall = async () => {
    setInstalling(true);
    setResult(null);
    try {
      await api.program.install({ agentId, text: code });
      setResult('✓ Program installed successfully. Existing commitments unchanged.');
    } catch (err) {
      setResult(`✗ Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div>
      <div style={{ marginBottom: '1rem' }}>
        <button
          className="button"
          onClick={handleInstall}
          disabled={installing}
        >
          {installing ? 'Installing...' : 'Install Program'}
        </button>
      </div>

      {result && (
        <div
          style={{
            padding: '0.75rem',
            borderRadius: '0.375rem',
            marginBottom: '1rem',
            background: result.startsWith('✓') ? '#10b98120' : '#ef444420',
            border: `1px solid ${result.startsWith('✓') ? '#10b981' : '#ef4444'}`,
            color: result.startsWith('✓') ? '#10b981' : '#ef4444',
          }}
        >
          {result}
        </div>
      )}

      <div style={{ border: '1px solid var(--border)', borderRadius: '0.375rem', overflow: 'hidden' }}>
        <Editor
          height="500px"
          defaultLanguage="lisp"
          theme="vs-dark"
          value={code}
          onChange={(value) => setCode(value || '')}
          options={{
            minimap: { enabled: false },
            fontSize: 14,
          }}
        />
      </div>
    </div>
  );
}

export default ProgramTab;

