import { Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Product } from './schemas/product.schema';

export interface ProductQueryOptions {
  category?: string;
  search?: string;
  featured?: boolean;
  isOurProduct?: boolean;
  limit?: number;
  summary?: boolean;
}

const SUMMARY_PROJECTION = '_id title image category material type tags brand featured isOurProduct';
const CACHE_TTL_MS = 5 * 60 * 1000;

@Injectable()
export class ProductsService implements OnModuleInit {
  private queryCache = new Map<string, { data: any; expiresAt: number }>();
  private inFlight = new Map<string, Promise<any>>();

  constructor(@InjectModel(Product.name) private productModel: Model<Product>) {}

  onModuleInit() {
    // Warm category counts and full catalog cache in background without blocking boot
    Promise.allSettled([this.getCategoryCounts(), this.findAll({})]).catch(() => {});
  }

  private invalidateCache() {
    this.queryCache.clear();
  }

  private getCached<T>(key: string): T | null {
    const entry = this.queryCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.queryCache.delete(key);
      return null;
    }
    return entry.data as T;
  }

  private setCached(key: string, data: any) {
    this.queryCache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  async findAll(optionsOrCategory?: string | ProductQueryOptions): Promise<any[]> {
    const opts: ProductQueryOptions =
      typeof optionsOrCategory === 'string'
        ? { category: optionsOrCategory }
        : optionsOrCategory || {};

    const cacheKey = `findAll:${JSON.stringify(opts)}`;
    const cached = this.getCached<any[]>(cacheKey);
    if (cached) return cached;

    if (this.inFlight.has(cacheKey)) {
      return this.inFlight.get(cacheKey);
    }

    const filter: any = {};
    if (opts.category && opts.category.trim() && opts.category.trim().toLowerCase() !== 'all') {
      const escaped = opts.category.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.category = new RegExp(`^${escaped}$`, 'i');
    }
    if (opts.search && opts.search.trim()) {
      const escapedSearch = opts.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const searchRegex = new RegExp(escapedSearch, 'i');
      filter.$or = [
        { title: searchRegex },
        { category: searchRegex },
        { material: searchRegex },
        { type: searchRegex },
        { brand: searchRegex },
        { tags: searchRegex },
        { description: searchRegex },
      ];
    }
    if (opts.featured !== undefined) {
      filter.featured = opts.featured;
    }
    if (opts.isOurProduct !== undefined) {
      filter.isOurProduct = opts.isOurProduct;
    }

    let query = this.productModel.find(filter).batchSize(2000);
    if (opts.summary) {
      query = query.select(SUMMARY_PROJECTION);
    }
    if (opts.limit && opts.limit > 0) {
      query = query.limit(opts.limit);
    }

    const promise = query
      .lean()
      .exec()
      .then((result) => {
        this.setCached(cacheKey, result);
        return result;
      })
      .finally(() => {
        this.inFlight.delete(cacheKey);
      });

    this.inFlight.set(cacheKey, promise);
    return promise;
  }

  async getCategoryCounts(): Promise<Record<string, number>> {
    const cacheKey = 'categoryCounts';
    const cached = this.getCached<Record<string, number>>(cacheKey);
    if (cached) return cached;

    const rows = await this.productModel
      .aggregate([{ $group: { _id: '$category', count: { $sum: 1 } } }])
      .exec();

    const counts: Record<string, number> = {};
    for (const row of rows) {
      if (row._id) {
        const key = String(row._id).trim();
        counts[key] = (counts[key] || 0) + row.count;
      }
    }
    this.setCached(cacheKey, counts);
    return counts;
  }

  async findOne(id: string): Promise<any> {
    const product = await this.productModel.findById(id).lean().exec();
    if (!product) {
      throw new NotFoundException('Product not found');
    }
    return product;
  }

  async create(createDto: any): Promise<Product> {
    const created = new this.productModel(createDto);
    const saved = await created.save();
    this.invalidateCache();
    return saved;
  }

  async update(id: string, updateDto: any): Promise<Product> {
    const updated = await this.productModel.findByIdAndUpdate(id, updateDto, { new: true }).exec();
    if (!updated) {
      throw new NotFoundException('Product not found');
    }
    this.invalidateCache();
    return updated;
  }

  async remove(id: string): Promise<any> {
    const result = await this.productModel.findByIdAndDelete(id).exec();
    if (!result) {
      throw new NotFoundException('Product not found');
    }
    this.invalidateCache();
    return result;
  }
}
