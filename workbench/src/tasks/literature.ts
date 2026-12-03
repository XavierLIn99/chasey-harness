export interface LiteratureHit {
  provider: 'Crossref' | 'DataCite';
  doi: string;
  title: string;
  year?: number;
  venue: string;
  abstract: string;
}
export interface LiteratureSearch { hits: LiteratureHit[]; issues: string[] }
