type Summary = {
  reconciledOrdersCount?: number; importedOrdersCount?: number; unmatchedOrdersCount?: number;
  totalRows?: number; distinctOrdersCount?: number;
};
export function StatementCounters({ summary }: { summary?: Summary | null }) {
  return <>
    <td className="py-2 pr-3">{summary?.reconciledOrdersCount ?? summary?.importedOrdersCount ?? 'Não informado'}</td>
    <td className="py-2 pr-3">{summary?.unmatchedOrdersCount ?? 'Não informado'}</td>
  </>;
}
