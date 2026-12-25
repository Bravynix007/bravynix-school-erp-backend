import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ExportRegistry } from '../../platform/exports/index.js';

/** Ads's tables in Super Admin's full Institution export (PLT-38, plan decision 2). */
@Injectable()
export class AdsExportTables implements OnModuleInit {
  constructor(private readonly registry: ExportRegistry) {}

  onModuleInit(): void {
    this.registry.add(
      'ads',
      // The Institution's own banners; a banner of the whole Society is the Society's.
      [{ table: 'ad_banners', purge: 'delete' }],
    );
  }
}
