import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { useState } from 'react';

function Timeline() {
  const [agentFilter, setAgentFilter] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['timeline', agentFilter],
    queryFn: () =>
      api.timeline.list(agentFilter ? { agent: agentFilter } : undefined),
  });

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Timeline & Replay</h1>
        <p className="page-description">
          Unified event stream across all agents
        </p>
      </div>

      <div className="card">
        <div style={{ marginBottom: '1rem' }}>
          <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem' }}>
            Filter by Agent (optional)
          </label>
          <input
            className="input"
            type="text"
            value={agentFilter}
            onChange={(e) => setAgentFilter(e.target.value)}
            placeholder="Enter agent ID..."
            style={{ width: '300px' }}
          />
        </div>

        {isLoading ? (
          <div className="loading">Loading timeline...</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Event Type</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {data?.events.map((event) => (
                <tr key={event.id}>
                  <td>{new Date(event.timestamp * 1000).toLocaleString()}</td>
                  <td><span className="badge">{event.eventType}</span></td>
                  <td style={{ maxWidth: '400px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    <code style={{ fontSize: '0.75rem' }}>
                      {JSON.stringify(event, null, 2).substring(0, 200)}
                    </code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export default Timeline;

