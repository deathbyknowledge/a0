import { createContext, useContext, useState, ReactNode } from 'react';

interface WorkspaceContextType {
  workspaceId: string;
  setWorkspaceId: (id: string) => void;
}

const WorkspaceContext = createContext<WorkspaceContextType | undefined>(undefined);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [workspaceId, setWorkspaceId] = useState(() => {
    // Try to get from localStorage, default to "default"
    return localStorage.getItem('workspaceId') || 'default';
  });

  const handleSetWorkspaceId = (id: string) => {
    setWorkspaceId(id);
    localStorage.setItem('workspaceId', id);
  };

  return (
    <WorkspaceContext.Provider value={{ workspaceId, setWorkspaceId: handleSetWorkspaceId }}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const context = useContext(WorkspaceContext);
  if (context === undefined) {
    throw new Error('useWorkspace must be used within a WorkspaceProvider');
  }
  return context;
}

