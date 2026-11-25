import mongoose from 'mongoose';

const { Schema } = mongoose;

const PharmacyRouteSchema = new Schema(
  {
    pharmacyId: {
      type: String,
      required: true,
      unique: true
    },
    name: {
      type: String,
      required: false
    },
    scriptUrl: {
      type: String,
      required: true
    }
  },
  {
    timestamps: true
  }
);

export const PharmacyRoute = mongoose.model('PharmacyRoute', PharmacyRouteSchema);
