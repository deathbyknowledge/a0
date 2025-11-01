import { createContext, useContext, useState, ReactNode, useEffect } from 'react';
import { api } from '../api/client';

type UserRole = 'operator' | 'power';

interface UserContextType {
  role: UserRole;
  setRole: (role: UserRole) => void;
  isLoading: boolean;
}

const UserContext = createContext<UserContextType | undefined>(undefined);

export function UserProvider({ children }: { children: ReactNode }) {
  const [role, setRole] = useState<UserRole>('power');
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    // For MVP: Mock role from localStorage, default to 'power'
    const storedRole = localStorage.getItem('user_role') as UserRole;
    if (storedRole) {
      setRole(storedRole);
    }
    setIsLoading(false);
  }, []);

  const handleSetRole = (newRole: UserRole) => {
    setRole(newRole);
    localStorage.setItem('user_role', newRole);
  };

  return (
    <UserContext.Provider value={{ role, setRole: handleSetRole, isLoading }}>
      {children}
    </UserContext.Provider>
  );
}

export function useUser() {
  const context = useContext(UserContext);
  if (context === undefined) {
    throw new Error('useUser must be used within a UserProvider');
  }
  return context;
}

