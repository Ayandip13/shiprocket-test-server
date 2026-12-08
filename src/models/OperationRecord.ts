import mongoose, { Schema, Document } from 'mongoose';

export type OperationType =
  | 'CREATE_ORDER'
  | 'ASSIGN_AWB'
  | 'GENERATE_LABEL'
  | 'SCHEDULE_PICKUP'
  | 'GENERATE_MANIFEST'
  | 'GENERATE_INVOICE'
  | 'CANCEL_SHIPMENT'
  | 'CREATE_RETURN'
  | 'CREATE_PORTER_BOOKING'
  | 'CANCEL_PORTER_BOOKING';

export type OperationStatus =
  | 'CLAIMED'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'RECONCILIATION_REQUIRED';

export interface IOperationRecord extends Document {
  operationType: OperationType;
  idempotencyKey: string;
  fulfillmentOrderId: mongoose.Types.ObjectId;
  shipmentId?: mongoose.Types.ObjectId;
  status: OperationStatus;
  retryAttempts: number;
  reconciliationNotes?: string;
  lastError?: string;
  resultSnapshot?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const operationRecordSchema = new Schema<IOperationRecord>(
  {
    operationType: {
      type: String,
      enum: [
        'CREATE_ORDER',
        'ASSIGN_AWB',
        'GENERATE_LABEL',
        'SCHEDULE_PICKUP',
        'GENERATE_MANIFEST',
        'GENERATE_INVOICE',
        'CANCEL_SHIPMENT',
        'CREATE_RETURN',
        'CREATE_PORTER_BOOKING',
        'CANCEL_PORTER_BOOKING',
      ],
      required: true,
      index: true,
    },
    idempotencyKey: { type: String, required: true, unique: true, index: true },
    fulfillmentOrderId: { type: Schema.Types.ObjectId, ref: 'FulfillmentOrder', required: true, index: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', index: true },
    status: {
      type: String,
      enum: ['CLAIMED', 'SUCCEEDED', 'FAILED', 'RECONCILIATION_REQUIRED'],
      default: 'CLAIMED',
      index: true,
    },
    retryAttempts: { type: Number, default: 0 },
    reconciliationNotes: { type: String },
    lastError: { type: String },
    resultSnapshot: { type: Schema.Types.Mixed },
  },
  { timestamps: true }
);

export const OperationRecord = mongoose.model<IOperationRecord>(
  'OperationRecord',
  operationRecordSchema
);

