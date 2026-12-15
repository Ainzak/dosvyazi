using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Api.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class BotChangePlans : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "ApplyChanges",
                table: "BotInstallations",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<Guid[]>(
                name: "AutomaticCategoryIds",
                table: "BotInstallations",
                type: "uuid[]",
                nullable: false,
                defaultValue: new Guid[0]);

            migrationBuilder.AddColumn<bool>(
                name: "PlanChanges",
                table: "BotInstallations",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<Guid>(
                name: "BotInstallationId",
                table: "AuditEntries",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "BotChangePlans",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    BotId = table.Column<Guid>(type: "uuid", nullable: false),
                    CommunityId = table.Column<Guid>(type: "uuid", nullable: false),
                    Revision = table.Column<long>(type: "bigint", nullable: false),
                    RequestId = table.Column<Guid>(type: "uuid", nullable: false),
                    RequestHash = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    Changes = table.Column<string>(type: "jsonb", nullable: false),
                    ExpiresAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    ReviewerId = table.Column<Guid>(type: "uuid", nullable: true),
                    Rejected = table.Column<bool>(type: "boolean", nullable: false),
                    ApplyRequestId = table.Column<Guid>(type: "uuid", nullable: true),
                    AppliedRevision = table.Column<long>(type: "bigint", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_BotChangePlans", x => x.Id);
                    table.ForeignKey(
                        name: "FK_BotChangePlans_BotInstallations_BotId",
                        column: x => x.BotId,
                        principalTable: "BotInstallations",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_BotChangePlans_BotId_ApplyRequestId",
                table: "BotChangePlans",
                columns: new[] { "BotId", "ApplyRequestId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_BotChangePlans_BotId_RequestId",
                table: "BotChangePlans",
                columns: new[] { "BotId", "RequestId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_BotChangePlans_CommunityId_ExpiresAt",
                table: "BotChangePlans",
                columns: new[] { "CommunityId", "ExpiresAt" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "BotChangePlans");

            migrationBuilder.DropColumn(
                name: "ApplyChanges",
                table: "BotInstallations");

            migrationBuilder.DropColumn(
                name: "AutomaticCategoryIds",
                table: "BotInstallations");

            migrationBuilder.DropColumn(
                name: "PlanChanges",
                table: "BotInstallations");

            migrationBuilder.DropColumn(
                name: "BotInstallationId",
                table: "AuditEntries");
        }
    }
}
