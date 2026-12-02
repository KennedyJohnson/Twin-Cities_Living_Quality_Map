import { redirect } from 'next/navigation';

// Data Sources was merged into the Methods page (/about); keep old links working.
export default function DataSourcesPage() {
  redirect('/about#data-sources');
}
