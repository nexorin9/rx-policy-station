import { CSSProperties, ReactNode } from 'react';

export interface TableColumn<T> {
  key: string;
  title: ReactNode;
  render: (row: T, index: number) => ReactNode;
  width?: number | string;
  align?: 'left' | 'center' | 'right';
  style?: CSSProperties;
}

export interface TableProps<T> {
  columns: TableColumn<T>[];
  data: T[];
  rowKey: (row: T, index: number) => string;
  empty?: ReactNode;
  onRowClick?: (row: T) => void;
  size?: 'small' | 'medium';
  'data-testid'?: string;
}

const tableStyle: CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: '0.875rem',
};

const thStyle = (align: TableColumn<unknown>['align']): CSSProperties => ({
  textAlign: align ?? 'left',
  padding: '0.625rem 0.875rem',
  fontWeight: 600,
  color: '#374151',
  background: '#f9fafb',
  borderBottom: '1px solid #e5e7eb',
  whiteSpace: 'nowrap',
});

export function Table<T>({
  columns,
  data,
  rowKey,
  empty,
  onRowClick,
  size = 'small',
  'data-testid': testId,
}: TableProps<T>) {
  const cellPadding = size === 'small' ? '0.5rem 0.875rem' : '0.75rem 1rem';

  return (
    <table style={tableStyle} data-testid={testId}>
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c.key} style={{ ...thStyle(c.align), width: c.width, ...c.style }}>
              {c.title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {data.length === 0 ? (
          <tr>
            <td
              colSpan={columns.length}
              style={{ padding: cellPadding, color: '#9ca3af', textAlign: 'center' }}
            >
              {empty ?? '— 无数据 —'}
            </td>
          </tr>
        ) : (
          data.map((row, idx) => (
            <tr
              key={rowKey(row, idx)}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              style={{
                cursor: onRowClick ? 'pointer' : 'default',
                borderBottom: '1px solid #f3f4f6',
              }}
            >
              {columns.map((c) => (
                <td
                  key={c.key}
                  style={{
                    padding: cellPadding,
                    textAlign: c.align ?? 'left',
                    color: '#1f2937',
                    verticalAlign: 'top',
                  }}
                >
                  {c.render(row, idx)}
                </td>
              ))}
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
}
