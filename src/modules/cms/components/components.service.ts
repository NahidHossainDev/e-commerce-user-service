import { Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClientSession } from 'mongoose';
import {
  ImageAttachedEvent,
  MediaEvent,
} from 'src/common/events/media.events';
import { collectMediaIds } from 'src/utils/helpers/media-helper';
import { CmsComponentsRepository } from './components.repository';
import {
  CreateCmsComponentDto,
  ReorderComponentsDto,
  UpdateCmsComponentDto,
} from './dto/component.dto';
import { CmsComponentDocument } from './schemas/component.schema';
import { ComponentValidationService } from './validation.service';

@Injectable()
export class CmsComponentsService {
  constructor(
    private readonly componentsRepository: CmsComponentsRepository,
    private readonly validationService: ComponentValidationService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * Marks uploaded images in the component data as ACTIVE so the temp-file
   * cleanup keeps them. Images are not detached on edit/delete: detaching
   * deletes the file, and duplicated components or cloned pages share URLs.
   */
  private attachMedia(component: CmsComponentDocument): void {
    const ownerId = String(component._id);
    for (const mediaId of collectMediaIds(component.data)) {
      this.eventEmitter.emit(
        MediaEvent.IMAGE_ATTACHED,
        new ImageAttachedEvent(mediaId, ownerId, 'cms-component'),
      );
    }
  }

  async create(
    pageId: string,
    dto: CreateCmsComponentDto,
    session?: ClientSession,
  ): Promise<CmsComponentDocument> {
    const validatedData = await this.validationService.validateData(
      dto.componentType,
      dto.data,
    );
    dto.data = validatedData;
    const component = await this.componentsRepository.create(
      pageId,
      dto,
      session,
    );
    this.attachMedia(component);
    return component;
  }

  async findOne(id: string): Promise<CmsComponentDocument> {
    const component = await this.componentsRepository.findById(id);
    if (!component) {
      throw new NotFoundException(`CMS Component with ID ${id} not found`);
    }
    return component;
  }

  async findByPageId(
    pageId: string,
    filterVisible = false,
  ): Promise<CmsComponentDocument[]> {
    return await this.componentsRepository.findByPageId(pageId, filterVisible);
  }

  async update(
    id: string,
    dto: UpdateCmsComponentDto,
    session?: ClientSession,
  ): Promise<CmsComponentDocument> {
    const existing = await this.findOne(id);

    if (dto.data) {
      const type = dto.componentType || existing.componentType;
      const validatedData = await this.validationService.validateData(
        type,
        dto.data,
      );
      dto.data = validatedData;
    }

    const component = await this.componentsRepository.update(
      id,
      dto,
      session,
    );
    if (dto.data) this.attachMedia(component);
    return component;
  }

  async remove(
    id: string,
    session?: ClientSession,
  ): Promise<CmsComponentDocument> {
    return await this.componentsRepository.delete(id, session);
  }

  async removeByPageId(pageId: string, session?: ClientSession): Promise<void> {
    await this.componentsRepository.deleteByPageId(pageId, session);
  }

  async reorder(
    dto: ReorderComponentsDto,
    session?: ClientSession,
  ): Promise<void> {
    await this.componentsRepository.reorder(dto.components, session);
  }

  async duplicateComponent(
    id: string,
    session?: ClientSession,
  ): Promise<CmsComponentDocument> {
    const source = await this.findOne(id);

    // Create cloned component incrementing order index by 1
    const createDto: CreateCmsComponentDto = {
      componentType: source.componentType,
      order: source.order + 1,
      isVisible: source.isVisible,
      settings: source.settings,
      data: source.data,
    };

    return await this.componentsRepository.create(
      source.pageId.toString(),
      createDto,
      session,
    );
  }

  async cloneComponentsForPage(
    sourcePageId: string,
    targetPageId: string,
    session?: ClientSession,
  ): Promise<CmsComponentDocument[]> {
    return await this.componentsRepository.cloneComponents(
      sourcePageId,
      targetPageId,
      session,
    );
  }
}
