using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Api.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class SharedBotApplications : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "ApplicationId",
                table: "BotInstallations",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "BotApplications",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    OwnerId = table.Column<Guid>(type: "uuid", nullable: false),
                    RequestId = table.Column<Guid>(type: "uuid", nullable: false),
                    Name = table.Column<string>(type: "character varying(40)", maxLength: 40, nullable: false),
                    Description = table.Column<string>(type: "character varying(180)", maxLength: 180, nullable: false),
                    TokenHash = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    TokenVersion = table.Column<int>(type: "integer", nullable: false),
                    ExpiresAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    ReadStructure = table.Column<bool>(type: "boolean", nullable: false),
                    SendMessages = table.Column<bool>(type: "boolean", nullable: false),
                    CommandsEnabled = table.Column<bool>(type: "boolean", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_BotApplications", x => x.Id);
                    table.ForeignKey(
                        name: "FK_BotApplications_AspNetUsers_OwnerId",
                        column: x => x.OwnerId,
                        principalTable: "AspNetUsers",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_BotInstallations_ApplicationId_CommunityId",
                table: "BotInstallations",
                columns: new[] { "ApplicationId", "CommunityId" },
                unique: true,
                filter: "\"ApplicationId\" IS NOT NULL AND \"DisabledAt\" IS NULL");

            migrationBuilder.CreateIndex(
                name: "IX_BotApplications_OwnerId_RequestId",
                table: "BotApplications",
                columns: new[] { "OwnerId", "RequestId" },
                unique: true);

            migrationBuilder.AddForeignKey(
                name: "FK_BotInstallations_BotApplications_ApplicationId",
                table: "BotInstallations",
                column: "ApplicationId",
                principalTable: "BotApplications",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_BotInstallations_BotApplications_ApplicationId",
                table: "BotInstallations");

            migrationBuilder.DropTable(
                name: "BotApplications");

            migrationBuilder.DropIndex(
                name: "IX_BotInstallations_ApplicationId_CommunityId",
                table: "BotInstallations");

            migrationBuilder.DropColumn(
                name: "ApplicationId",
                table: "BotInstallations");
        }
    }
}
