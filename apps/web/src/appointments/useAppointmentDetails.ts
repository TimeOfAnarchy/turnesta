import { useQuery } from '@tanstack/react-query';
import { appointmentApi } from '../appointments';
export function useAppointmentDetails({
  id,
  opening,
  tenant,
  location,
}: { id: string; opening: string; tenant: string; location: string }) {
  const detail = useQuery({
    queryKey: ['organization', tenant, 'appointment-detail', location, id, opening],
    queryFn: ({ signal }) => appointmentApi.get(
      tenant, location, id, AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    ),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  return detail;
}
