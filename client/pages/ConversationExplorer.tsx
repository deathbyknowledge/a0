import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';

function ConversationExplorer() {
  const { id } = useParams<{ id: string }>();

  const { data, isLoading } = useQuery({
    queryKey: ['conversation', id],
    queryFn: () => api.chat.list(id || 'default'),
    enabled: !!id,
  });

  if (isLoading) {
    return <div className="loading">Loading conversation...</div>;
  }

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Conversation: {id}</h1>
        <p className="page-description">Message thread view</p>
      </div>

      <div className="card">
        <table className="table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Type</th>
              <th>From</th>
              <th>To</th>
              <th>Sent At</th>
              <th>Content</th>
            </tr>
          </thead>
          <tbody>
            {data?.messages.map((msg) => (
              <tr key={msg.id}>
                <td>{msg.id}</td>
                <td><span className="badge">{msg.type}</span></td>
                <td>{msg.src}</td>
                <td>{msg.dst}</td>
                <td>{new Date(msg.sentAt * 1000).toLocaleString()}</td>
                <td style={{ maxWidth: '300px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {JSON.stringify(msg.content)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default ConversationExplorer;

